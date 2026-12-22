/**
 * Backups on their way to or from the browser. Vercel caps a request or a response at
 * 4.5 MB, so a backup is stored for an hour and sent in parts, and an uploaded backup
 * arrives in parts and is put together here. Only the person who started it can use it.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { todayInTimeZone } from "@/lib/dates";
import { BackupFileError, collectBackup, packBackup, restoreBackup, summarise, unpackBackup, type BackupSummary, type RestoreResult } from "./backup";

/** Bytes per downloaded part, and per uploaded part (under Vercel's 4.5 MB). */
export const DOWNLOAD_PART = 4 * 1024 * 1024;
export const UPLOAD_PART = 3 * 1024 * 1024;
export const MAX_UPLOAD = 400 * 1024 * 1024;
const KEEP_MS = 60 * 60 * 1000;

type Person = Actor & { id: string; email?: string | null };
type Meta = { ip: string; userAgent: string };

const sweep = () => prisma.backupFile.deleteMany({ where: { expiresAt: { lt: new Date() } } });

export type PreparedBackup = { id: string; fileName: string; size: number; parts: number; records: number };

/** Makes a backup of a workspace (a consistent snapshot) and keeps it for an hour to be downloaded. */
export async function prepareBackup(workspaceId: string, actor: Person, meta: Meta, by: "MEMBER" | "SUPER_ADMIN"): Promise<PreparedBackup> {
  await sweep();
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { code: true, timeZone: true } });
  if (!ws) throw notFound("Workspace not found");
  const body = await prisma.$transaction((tx) => collectBackup(tx, workspaceId, { name: actor.name, email: actor.email ?? null }), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 240_000,
    maxWait: 15_000,
  });
  const file = packBackup(body);
  const records = Object.values(body.tables).reduce((s, t) => s + t.rows.length, 0);
  const fileName = `BIZACC-${ws.code}-${todayInTimeZone(ws.timeZone)}.bizacc`;
  const row = await prisma.backupFile.create({
    data: { workspaceId, purpose: "BACKUP", fileName, size: file.length, data: new Uint8Array(file), createdById: actor.id, expiresAt: new Date(Date.now() + KEEP_MS) },
    select: { id: true },
  });
  await audit(prisma, {
    workspaceId, actor, entityType: "WORKSPACE", entityId: workspaceId, action: "BACKUP_DOWNLOADED",
    after: { fileName, bytes: file.length, records, by: by === "SUPER_ADMIN" ? "Super Admin" : "member" }, ip: meta.ip, userAgent: meta.userAgent,
  });
  return { id: row.id, fileName, size: file.length, parts: Math.max(1, Math.ceil(file.length / DOWNLOAD_PART)), records };
}

/** One part of a prepared backup, for the person who prepared it. */
export async function backupPart(workspaceId: string, id: string, actorId: string, part: number) {
  if (!Number.isInteger(part) || part < 0) throw badRequest("Choose a part of the backup.");
  const [row] = await prisma.$queryRaw<{ part: Uint8Array; size: number; fileName: string }[]>`
    SELECT substring(data FROM ${part * DOWNLOAD_PART + 1}::int FOR ${DOWNLOAD_PART}::int) AS part, size, "fileName"
    FROM backup_files WHERE id=${id} AND purpose='BACKUP' AND "workspaceId"=${workspaceId} AND "createdById"=${actorId} AND "expiresAt" > (now() AT TIME ZONE 'UTC')`;
  if (!row) throw notFound("This backup has expired. Make a new one.");
  if (part * DOWNLOAD_PART >= row.size) throw badRequest("The backup has no such part.");
  return { bytes: Buffer.from(row.part), fileName: row.fileName };
}

export function partResponse(bytes: Buffer, fileName: string) {
  return new Response(new Uint8Array(bytes), {
    headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "content-disposition": `attachment; filename="${fileName.replace(/[^\w.-]/g, "_")}"` },
  });
}

// ───────────────────────────── Restore (Super Admin) ─────────────────────────────

export async function startUpload(actor: Person, fileName: string, size: number) {
  if (!Number.isInteger(size) || size <= 0) throw badRequest("Choose a backup file.");
  if (size > MAX_UPLOAD) throw badRequest("The file is larger than 400 MB.");
  if (!/\.bizacc$/i.test(fileName)) throw badRequest("Choose a BIZACC backup file (.bizacc).");
  await sweep();
  const row = await prisma.backupFile.create({
    data: { purpose: "RESTORE", fileName: fileName.slice(0, 160), size: 0, data: new Uint8Array(0), createdById: actor.id, expiresAt: new Date(Date.now() + KEEP_MS) },
    select: { id: true },
  });
  return { id: row.id, partSize: UPLOAD_PART };
}

/** Adds the next part of an upload. Parts must come in order: `offset` is how much has arrived so far. */
export async function appendUpload(id: string, actorId: string, offset: number, bytes: Buffer) {
  if (!bytes.length) throw badRequest("The part is empty.");
  if (bytes.length > UPLOAD_PART) throw badRequest("The part is too large.");
  const done = await prisma.$executeRaw`UPDATE backup_files SET data = data || ${bytes}, size = size + ${bytes.length}
    WHERE id=${id} AND purpose='RESTORE' AND "createdById"=${actorId} AND size=${offset} AND size + ${bytes.length} <= ${MAX_UPLOAD} AND "expiresAt" > (now() AT TIME ZONE 'UTC')`;
  if (!done) throw conflict("The upload went out of order or has expired. Start again.");
  return { size: offset + bytes.length };
}

async function uploaded(id: string, actorId: string) {
  const row = await prisma.backupFile.findFirst({ where: { id, purpose: "RESTORE", createdById: actorId, expiresAt: { gt: new Date() } }, select: { data: true, fileName: true } });
  if (!row) throw notFound("The uploaded backup has expired. Upload it again.");
  try {
    return { body: unpackBackup(Buffer.from(row.data)), fileName: row.fileName };
  } catch (e) {
    if (e instanceof BackupFileError) throw badRequest(e.message);
    throw e;
  }
}

/** What an uploaded backup holds, before restoring it. */
export async function inspectUpload(id: string, actorId: string): Promise<BackupSummary & { fileName: string }> {
  const { body, fileName } = await uploaded(id, actorId);
  return { ...(await summarise(prisma, body)), fileName };
}

/** Restores an uploaded backup as a new workspace, then deletes the upload. */
export async function runRestore(id: string, actor: Person, meta: Meta, target: { name: string; code: string }): Promise<RestoreResult> {
  const { body, fileName } = await uploaded(id, actorId(actor));
  if (await prisma.workspace.findUnique({ where: { code: target.code }, select: { id: true } })) {
    throw conflict(`The workspace code ${target.code} is already used. Choose another.`);
  }
  const result = await prisma.$transaction(
    async (tx) => {
      const r = await restoreBackup(tx, body, { ...target, actorId: actor.id });
      const after = { fileName, from: body.source, backupMadeAt: body.createdAt, records: r.records, peopleNotFound: r.unmatched };
      await audit(tx, { workspaceId: r.workspaceId, actor, entityType: "WORKSPACE", entityId: r.workspaceId, action: "WORKSPACE_RESTORED", after, ip: meta.ip, userAgent: meta.userAgent });
      await audit(tx, { workspaceId: null, actor, entityType: "WORKSPACE", entityId: r.workspaceId, action: "WORKSPACE_RESTORED", after: { ...after, name: target.name, code: target.code }, ip: meta.ip, userAgent: meta.userAgent });
      return r;
    },
    { timeout: 290_000, maxWait: 15_000 },
  );
  await prisma.backupFile.delete({ where: { id } }).catch(() => {});
  return result;
}

const actorId = (a: Person) => a.id;
