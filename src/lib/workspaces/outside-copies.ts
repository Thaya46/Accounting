/**
 * Copies of the automatic backups outside this database, so losing the database doesn't lose the backups with it.
 * The daily job copies each new backup to the storage set up on the server. A copy that fails is tried again on
 * the next run for as long as the backup itself is kept.
 */
import { prisma } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { isoDate } from "@/lib/dates";
import { reportProblem } from "@/lib/problems/report";
import { OutsideStorageError, outsideStorage, putOutside, type OutsideStorage } from "./outside-storage";

const SYSTEM: Actor = { id: null, name: "System (automatic backup)" };
const WAITING = { purpose: "AUTO", outsideAt: null, workspaceId: { not: null } } as const;

export type OutsideCopy = { workspace: string; fileName: string; error?: string; skipped?: boolean };

/** The file's name in the storage: with the time it was made, so two of one day don't replace each other. */
const copyName = (fileName: string, made: Date) => fileName.replace(/(\.bizacc)?$/, `-${made.toISOString().slice(11, 19).replaceAll(":", "")}.bizacc`);

async function copyOne(s: OutsideStorage, id: string, ws: { id: string; code: string }, timeoutMs: number) {
  // Pruned while waiting its turn: nothing left to copy.
  const row = await prisma.backupFile.findUnique({ where: { id }, select: { fileName: true, size: true, createdAt: true, data: true } });
  if (!row) return;
  const path = await putOutside(s, `${ws.code}/${isoDate(row.createdAt).slice(0, 4)}/${copyName(row.fileName, row.createdAt)}`, row.data, { timeoutMs });
  await prisma.backupFile.updateMany({ where: { id }, data: { outsideAt: new Date(), outsidePath: path, outsideError: null } });
  await audit(prisma, { workspaceId: ws.id, actor: SYSTEM, entityType: "WORKSPACE", entityId: ws.id, action: "AUTO_BACKUP_COPIED", after: { fileName: row.fileName, bytes: row.size, storage: s.host, region: s.region, place: s.place, path } });
}

/** Copies the stored backups that have no copy yet, newest first, within a time budget. Nothing when no storage is set up. */
export async function runOutsideCopies(budgetMs = 30_000): Promise<OutsideCopy[]> {
  const { storage, problem, missing } = outsideStorage();
  if (!storage) {
    // Half set up: someone meant copies to be made.
    if (problem || missing.length) throw new OutsideStorageError(problem ?? `The storage for backup copies isn't set up completely: ${missing.join(", ")} missing.`, true);
    return [];
  }
  const until = Date.now() + budgetMs;
  const rows = await prisma.backupFile.findMany({ where: WAITING, orderBy: { createdAt: "desc" }, take: 200, select: { id: true, fileName: true, workspaceId: true } });
  const spaces = new Map((await prisma.workspace.findMany({ where: { id: { in: rows.map((r) => r.workspaceId!) } }, select: { id: true, name: true, code: true } })).map((w) => [w.id, w]));
  const results: OutsideCopy[] = [];
  let stop: string | null = null;
  for (const r of rows) {
    const ws = spaces.get(r.workspaceId!);
    if (!ws) continue;
    const left = until - Date.now();
    if (stop || left < 2000) {
      results.push({ workspace: ws.name, fileName: r.fileName, skipped: true });
      continue;
    }
    try {
      await copyOne(storage, r.id, ws, Math.min(left, 120_000));
      results.push({ workspace: ws.name, fileName: r.fileName });
    } catch (e) {
      const message = e instanceof OutsideStorageError ? e.message : "The copy couldn't be made.";
      console.error("[backup] Copy outside the site failed", e);
      await prisma.backupFile.updateMany({ where: { id: r.id }, data: { outsideError: message.slice(0, 300) } });
      reportProblem({ source: "JOB", error: e, doing: "Backup copy outside the site", workspaceId: ws.id });
      results.push({ workspace: ws.name, fileName: r.fileName, error: message });
      // A wrong key or bucket fails for every file alike, so the rest wait for the next run.
      if (e instanceof OutsideStorageError && e.setup) stop = message;
    }
  }
  return results;
}

/** For the Super Admin: whether copies are made, the latest one, and what is waiting. */
export async function outsideState() {
  const setup = outsideStorage();
  const [last, waiting, failed, on, businesses] = await Promise.all([
    prisma.backupFile.findFirst({ where: { purpose: "AUTO", outsideAt: { not: null } }, orderBy: { outsideAt: "desc" }, select: { outsideAt: true, fileName: true } }),
    prisma.backupFile.count({ where: WAITING }),
    prisma.backupFile.findFirst({ where: { ...WAITING, outsideError: { not: null } }, orderBy: { createdAt: "desc" }, select: { outsideError: true } }),
    prisma.workspace.count({ where: { status: "ACTIVE", settings: { autoBackup: { not: "OFF" } } } }),
    prisma.workspace.count({ where: { status: "ACTIVE" } }),
  ]);
  return { ...setup, last, waiting, error: failed?.outsideError ?? null, on, businesses };
}
export type OutsideState = Awaited<ReturnType<typeof outsideState>>;

/** Saves a few words in the storage, to see that it works. Returns where. */
export async function testOutsideStorage(by: string) {
  const { storage, problem, missing } = outsideStorage();
  if (!storage) throw new OutsideStorageError(problem ?? (missing.length ? `Still missing: ${missing.join(", ")}.` : "No storage is set up yet."), true);
  const text = `BIZACC storage test, ${new Date().toISOString()}, by ${by}.\nIt shows that backup copies can be saved here. You can delete this file.\n`;
  const path = await putOutside(storage, "test/bizacc-storage-test.txt", Buffer.from(text), { type: "text/plain; charset=utf-8", timeoutMs: 20_000 });
  return { path, bucket: storage.bucket, place: storage.place, region: storage.region };
}
