import Link from "next/link";
import { prisma } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { dailyJobState } from "@/lib/daily-job-state";
import { Alert } from "@/components/ui/feedback";

const link = "font-medium text-foreground underline underline-offset-2";

/** On the Super Admin's dashboard: failures nobody has dealt with, and a daily job that doesn't run. Nothing while all is well. */
export async function SiteHealth({ timeZone }: { timeZone: string }) {
  const open = await prisma.appProblem.aggregate({ where: { status: "OPEN" }, _count: true, _max: { lastAt: true } });
  return (
    <>
      {open._count > 0 && (
        <Alert variant="danger" title={open._count === 1 ? "1 problem on the site" : `${open._count} problems on the site`} className="mb-6">
          Something failed for someone, last on {formatDateTime(open._max.lastAt!, timeZone)}.{" "}
          <Link href="/admin/problems" className={link}>
            See what it is
          </Link>
        </Alert>
      )}
      <DailyJobLate timeZone={timeZone} />
    </>
  );
}

export async function DailyJobLate({ timeZone }: { timeZone: string }) {
  const job = await dailyJobState();
  if (!job.late) return null;
  return (
    <Alert variant="warning" title={job.at ? "The daily job has stopped running" : "The daily job has never run"} className="mb-6">
      {job.at && `It last ran on ${formatDateTime(job.at, timeZone)}. `}It makes recurring invoices, sends the daily summaries and makes the automatic backups, so none of that happens now.{" "}
      {process.env.VERCEL !== "1"
        ? "Look at the last runs of the scheduled job on your server (on DigitalOcean: the app's Activity tab, job \"daily\"). It should run: npm run job -- daily."
        : job.secretMissing
        ? "CRON_SECRET is not set. In Vercel open the project, then Settings → Environment Variables, add CRON_SECRET with a long random value and redeploy."
        : "In Vercel open the project, then Settings → Cron Jobs, and look at the last runs."}
    </Alert>
  );
}
