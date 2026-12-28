/** When the once-a-day work last ran, and what it did. */
import { prisma } from "@/lib/db";

/** Two days and a bit: one run may be late, or missed while the site was being updated. */
export const DAILY_JOB_LATE_MS = 50 * 3_600_000;

export type DailyJobRecord = { seconds: number; invoices: number; summaries: number; backups: number; /** Copies of backups made outside the site. */ copies?: number; /** Emails about entries waiting for approval. */ approvals?: number; failed: number; waiting: number };

export type DailyJobState = { at: Date | null; late: boolean; record: DailyJobRecord | null; /** The scheduler can't get in at all. */ secretMissing: boolean };

export async function dailyJobState(now = Date.now()): Promise<DailyJobState> {
  const row = await prisma.platformSettings.findFirst({ select: { dailyJobAt: true, dailyJob: true } });
  const at = row?.dailyJobAt ?? null;
  return { at, late: !at || now - at.getTime() > DAILY_JOB_LATE_MS, record: (row?.dailyJob as unknown as DailyJobRecord | null) ?? null, secretMissing: !process.env.CRON_SECRET?.trim() };
}
