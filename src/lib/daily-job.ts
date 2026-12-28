/** The once-a-day work: recurring invoices, summary emails, approval reminders, automatic backups with a copy outside the site, and clearing out old problems. */
import { prisma } from "@/lib/db";
import type { DailyJobRecord } from "@/lib/daily-job-state";
import { tidyAuthRecords } from "@/lib/auth/rate-limit";
import { runApprovalReminders } from "@/lib/accounting/approval-mail";
import { runRecurringInvoices } from "@/lib/accounting/recurring";
import { reportProblem } from "@/lib/problems/report";
import { tidyProblems } from "@/lib/problems/store";
import { runScheduledSummaries } from "@/lib/summaries";
import { runAutoBackups } from "@/lib/workspaces/auto-backup";
import { runOutsideCopies } from "@/lib/workspaces/outside-copies";

/** Each part runs whatever happened to the one before it, and what was done is kept for the Super Admin. */
export async function runDailyJob(now = new Date()) {
  const started = Date.now();
  let broken = 0;
  const part = async <T>(doing: string, work: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await work();
    } catch (e) {
      broken += 1;
      console.error(`[daily job] ${doing} failed`, e);
      reportProblem({ source: "JOB", error: e, doing });
      return [];
    }
  };
  // Invoices first: customers wait for them, and a slow email run shouldn't hold them up. What isn't reached waits for tomorrow.
  const recurring = await part("Recurring invoices", () => runRecurringInvoices(now, 80_000));
  const summaries = await part("Summary emails", () => runScheduledSummaries("daily"));
  const reminders = await part("Approval reminders", () => runApprovalReminders(now));
  // What the emails left of the run, less a minute to spare.
  const backups = await part("Automatic backups", () => runAutoBackups(now, Math.max(30_000, 220_000 - (Date.now() - started))));
  const copies = await part("Backup copies outside the site", () => runOutsideCopies(Math.max(15_000, 275_000 - (Date.now() - started))));
  await part("Clearing out old problems", async () => {
    await tidyProblems(now);
    return [];
  });
  await part("Clearing out old sign-in records", async () => {
    await tidyAuthRecords(now);
    return [];
  });
  const record: DailyJobRecord = {
    seconds: Math.round((Date.now() - started) / 1000),
    invoices: recurring.reduce((n, r) => n + r.made, 0),
    summaries: summaries.filter((r) => !("error" in r)).length,
    backups: backups.filter((r) => r.fileName).length,
    copies: copies.filter((r) => !r.error && !r.skipped).length,
    approvals: reminders.reduce((n, r) => n + r.emails, 0),
    failed: broken + recurring.reduce((n, r) => n + r.problems, 0) + summaries.filter((r) => "error" in r).length + backups.filter((r) => r.error).length + copies.filter((r) => r.error).length + reminders.filter((r) => r.error).length,
    waiting: recurring.filter((r) => r.skipped).length + backups.filter((r) => r.skipped).length + copies.filter((r) => r.skipped).length + reminders.filter((r) => r.skipped).length,
  };
  // Written directly, so the settings page doesn't show this as somebody's change to the settings.
  const saved = await prisma.$executeRaw`UPDATE platform_settings SET "dailyJobAt" = ${now.toISOString()}::timestamp, "dailyJob" = ${JSON.stringify(record)}::jsonb WHERE id = 'platform'`;
  if (!saved) await prisma.platformSettings.create({ data: { id: "platform", dailyJobAt: now, dailyJob: { ...record } } });
  return { results: summaries, recurring, reminders, backups, copies, record };
}
