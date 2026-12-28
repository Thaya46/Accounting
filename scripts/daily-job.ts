/**
 * The scheduled work, for hosts that run a command on a schedule instead of calling /api/cron/summaries:
 *   npm run job -- daily      # recurring invoices, summaries, reminders, backups and their outside copies
 *   npm run job -- monthly    # monthly summaries, on the 1st
 * Run it once per period: use either this or the web address, not both.
 */
import "dotenv/config";
import { runDailyJob } from "../src/lib/daily-job";
import { runScheduledSummaries } from "../src/lib/summaries";
import { prisma } from "../src/lib/db";

async function main() {
  const period = process.argv[2];
  if (period === "daily") {
    const { record } = await runDailyJob();
    console.log(JSON.stringify(record));
    if (record.failed) process.exitCode = 1;
  } else if (period === "monthly") {
    const results = await runScheduledSummaries("monthly");
    console.log(`${results.length} workspaces`);
    if (results.some((r) => "error" in r)) process.exitCode = 1;
  } else {
    console.error("Usage: npm run job -- daily|monthly");
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
