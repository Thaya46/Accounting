"use server";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { audit } from "@/lib/audit";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { rateLimit } from "@/lib/auth/rate-limit";
import { requestMeta } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { badRequest } from "@/lib/errors";
import { runOutsideCopies, testOutsideStorage } from "@/lib/workspaces/outside-copies";
import { OutsideStorageError } from "@/lib/workspaces/outside-storage";

/** What the storage answered is for the reader to act on, so it is shown as written. */
async function readable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw e instanceof OutsideStorageError ? badRequest(e.message) : e;
  }
}

async function guard(action: string) {
  const { user } = await requireSuperAdmin();
  return {
    user,
    record: async (after: object) => {
      const meta = await requestMeta();
      await audit(prisma, { workspaceId: null, actor: { id: user.id, name: user.name, email: user.email }, entityType: "PLATFORM_SETTINGS", entityId: "platform", action, after, ip: meta.ip, userAgent: meta.userAgent });
    },
    /** Each press sends files out, so not many in a row. */
    pace: async () => {
      if (!(await rateLimit(`outside:${user.id}`, 10, 600)).allowed) throw badRequest("That was pressed many times. Wait a few minutes and try again.");
    },
  };
}

export async function testStorageAction(): Promise<ActionResult> {
  const { user, pace, record } = await guard("BACKUP_STORAGE_TESTED");
  return actionResult(async () => {
    await pace();
    const r = await readable(() => testOutsideStorage(user.name));
    await record({ bucket: r.bucket, region: r.region, path: r.path });
    return `It works: a small test file was saved as ${r.path} in ${r.bucket}${r.place ? `, ${r.place}` : ""}.`;
  });
}

export async function copyNowAction(): Promise<ActionResult> {
  const { pace, record } = await guard("BACKUP_COPIES_MADE");
  const result = await actionResult(async () => {
    await pace();
    const rows = await readable(() => runOutsideCopies(80_000));
    const made = rows.filter((r) => !r.error && !r.skipped).length, failed = rows.find((r) => r.error), left = rows.filter((r) => r.skipped).length;
    if (made) await record({ copied: made });
    if (failed) throw badRequest(`${made ? `${made} copied. ` : ""}${failed.fileName}: ${failed.error}`);
    if (!rows.length) return "Everything was already copied.";
    return `${made === 1 ? "1 backup" : `${made} backups`} copied.${left ? ` ${left} left: press again, or the daily job copies them.` : ""}`;
  });
  revalidatePath("/admin/settings");
  return result;
}
