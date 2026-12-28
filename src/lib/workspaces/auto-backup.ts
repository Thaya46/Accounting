/**
 * Automatic backups. Workspaces that turn them on in Settings get a backup made every day or every
 * week by the platform's daily job, and the newest few are kept here to download. They are the same
 * signed files as a backup made by hand, and restore the same way. Copies outside this database are made in
 * outside-copies.ts, once a storage is set up on the server.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest, notFound } from "@/lib/errors";
import { reportProblem } from "@/lib/problems/report";
import { todayInTimeZone } from "@/lib/dates";
import { collectBackup, packBackup } from "./backup";
import { DOWNLOAD_PART } from "./backup-files";

export const AUTO_BACKUP_MODES = ["OFF", "DAILY", "WEEKLY"] as const;
export type AutoBackupMode = (typeof AUTO_BACKUP_MODES)[number];
export const isAutoBackupMode = (v: unknown): v is AutoBackupMode => AUTO_BACKUP_MODES.includes(v as AutoBackupMode);
export const AUTO_KEEP = { min: 1, max: 30 } as const;
/** Stored backups are removed by count (the newest kept); this only clears ones left behind. */
const STORED_MS = 400 * 24 * 60 * 60 * 1000;
const SYSTEM: Actor = { id: null, name: "System (automatic backup)" };
const HOUR = 60 * 60 * 1000;

export type StoredBackup = { id: string; fileName: string; size: number; parts: number; createdAt: string; /** When it was copied outside this site's database. */ outsideAt: string | null };

/** Automatic backups kept for a workspace, newest first. */
export async function listAutoBackups(workspaceId: string): Promise<StoredBackup[]> {
  const rows = await prisma.backupFile.findMany({
    where: { workspaceId, purpose: "AUTO" },
    select: { id: true, fileName: true, size: true, createdAt: true, outsideAt: true },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((r) => ({ ...r, parts: Math.max(1, Math.ceil(r.size / DOWNLOAD_PART)), createdAt: r.createdAt.toISOString(), outsideAt: r.outsideAt?.toISOString() ?? null }));
}

/** Whether a workspace's next automatic backup is due: a day apart (less an hour or so of slack), or a week. */
export function backupDue(mode: AutoBackupMode, last: Date | null, now: Date) {
  if (mode === "OFF") return false;
  if (!last) return true;
  return now.getTime() - last.getTime() >= (mode === "DAILY" ? 20 * HOUR : 6 * 24 * HOUR + 20 * HOUR);
}

/** Makes one automatic backup of a workspace and keeps only the newest `keep`. */
export async function makeAutoBackup(workspaceId: string, keep: number) {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { code: true, timeZone: true } });
  if (!ws) throw notFound("Workspace not found");
  const body = await prisma.$transaction((tx) => collectBackup(tx, workspaceId, { name: SYSTEM.name, email: null }), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 240_000,
    maxWait: 15_000,
  });
  const file = packBackup(body);
  const records = Object.values(body.tables).reduce((s, t) => s + t.rows.length, 0);
  const fileName = `BIZACC-${ws.code}-${todayInTimeZone(ws.timeZone)}-auto.bizacc`;
  const row = await prisma.backupFile.create({
    data: { workspaceId, purpose: "AUTO", fileName, size: file.length, data: new Uint8Array(file), createdById: "system", expiresAt: new Date(Date.now() + STORED_MS) },
    select: { id: true },
  });
  const old = await prisma.backupFile.findMany({ where: { workspaceId, purpose: "AUTO" }, orderBy: { createdAt: "desc" }, skip: Math.max(1, keep), select: { id: true } });
  if (old.length) await prisma.backupFile.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  await audit(prisma, { workspaceId, actor: SYSTEM, entityType: "WORKSPACE", entityId: workspaceId, action: "AUTO_BACKUP_MADE", after: { fileName, bytes: file.length, records, removed: old.length } });
  return { id: row.id, fileName, bytes: file.length, records, removed: old.length };
}

/**
 * The daily job: backs up every workspace whose automatic backup is due, longest-waiting first, within a
 * time budget (what isn't reached waits for the next run).
 */
export async function runAutoBackups(now = new Date(), budgetMs = 45_000) {
  const started = Date.now();
  const workspaces = await prisma.workspace.findMany({
    where: { status: "ACTIVE", settings: { autoBackup: { in: ["DAILY", "WEEKLY"] } } },
    select: { id: true, name: true, settings: { select: { autoBackup: true, autoBackupKeep: true } } },
  });
  const last = new Map(
    (await prisma.backupFile.groupBy({ by: ["workspaceId"], where: { purpose: "AUTO", workspaceId: { in: workspaces.map((w) => w.id) } }, _max: { createdAt: true } })).map((r) => [r.workspaceId, r._max.createdAt]),
  );
  const due = workspaces
    .filter((w) => backupDue(w.settings!.autoBackup as AutoBackupMode, last.get(w.id) ?? null, now))
    .sort((a, b) => (last.get(a.id)?.getTime() ?? 0) - (last.get(b.id)?.getTime() ?? 0));
  const results: { workspace: string; fileName?: string; bytes?: number; error?: string; skipped?: boolean }[] = [];
  for (const w of due) {
    if (Date.now() - started > budgetMs) {
      results.push({ workspace: w.name, skipped: true });
      continue;
    }
    try {
      const r = await makeAutoBackup(w.id, w.settings!.autoBackupKeep);
      results.push({ workspace: w.name, fileName: r.fileName, bytes: r.bytes });
    } catch (err) {
      console.error("[backup] Automatic backup failed", err);
      reportProblem({ source: "JOB", error: err, doing: "Automatic backup", workspaceId: w.id });
      results.push({ workspace: w.name, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

/** One part of a stored automatic backup. The first part's download is audited. */
export async function autoBackupPart(workspaceId: string, id: string, part: number, actor: Actor, meta: { ip?: string; userAgent?: string }) {
  if (!Number.isInteger(part) || part < 0) throw badRequest("Choose a part of the backup.");
  const [row] = await prisma.$queryRaw<{ part: Uint8Array; size: number; fileName: string }[]>`
    SELECT substring(data FROM ${part * DOWNLOAD_PART + 1}::int FOR ${DOWNLOAD_PART}::int) AS part, size, "fileName"
    FROM backup_files WHERE id=${id} AND purpose='AUTO' AND "workspaceId"=${workspaceId}`;
  if (!row) throw notFound("That backup is no longer kept.");
  if (part * DOWNLOAD_PART >= row.size) throw badRequest("The backup has no such part.");
  if (part === 0) await audit(prisma, { workspaceId, actor, entityType: "WORKSPACE", entityId: workspaceId, action: "BACKUP_DOWNLOADED", after: { fileName: row.fileName, bytes: row.size, automatic: true }, ip: meta.ip, userAgent: meta.userAgent });
  return { bytes: Buffer.from(row.part), fileName: row.fileName };
}

/** Turns automatic backups on or off for a workspace, and sets how many to keep. */
export async function saveAutoBackupSettings(workspaceId: string, actor: Actor, mode: AutoBackupMode, keep: number, meta: { ip?: string; userAgent?: string }) {
  if (!isAutoBackupMode(mode)) throw badRequest("Choose off, daily or weekly.");
  if (!Number.isInteger(keep) || keep < AUTO_KEEP.min || keep > AUTO_KEEP.max) throw badRequest(`Keep between ${AUTO_KEEP.min} and ${AUTO_KEEP.max} backups.`);
  const before = await prisma.workspaceSettings.findUniqueOrThrow({ where: { workspaceId }, select: { autoBackup: true, autoBackupKeep: true } });
  await prisma.workspaceSettings.update({ where: { workspaceId }, data: { autoBackup: mode, autoBackupKeep: keep } });
  // Fewer kept: the oldest go now. Turned off: the ones kept stay until removed by hand or turned on again.
  const old = await prisma.backupFile.findMany({ where: { workspaceId, purpose: "AUTO" }, orderBy: { createdAt: "desc" }, skip: keep, select: { id: true } });
  if (old.length) await prisma.backupFile.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  await audit(prisma, { workspaceId, actor, entityType: "WORKSPACE", entityId: workspaceId, action: "AUTO_BACKUP_SETTINGS", before, after: { autoBackup: mode, autoBackupKeep: keep, removed: old.length }, ip: meta.ip, userAgent: meta.userAgent });
}
