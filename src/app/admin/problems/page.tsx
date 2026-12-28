import Link from "next/link";
import { CircleCheck, Search, SearchX } from "lucide-react";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { getPlatformSettings } from "@/lib/admin/queries";
import { dailyJobState } from "@/lib/daily-job-state";
import { formatDateTime } from "@/lib/dates";
import { emailStatus } from "@/lib/email/send";
import { PROBLEM_WHAT, type ProblemSource } from "@/lib/problems/describe";
import { listProblems } from "@/lib/problems/store";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { DailyJobLate } from "@/components/admin/site-health";
import { InlineAction } from "@/app/w/[workspaceId]/payroll/inline-action";
import { markProblemAction, testAlertAction } from "./actions";

export const metadata = { title: "Problems" };

const times = (n: number) => (n === 1 ? "Once" : `${n.toLocaleString("en-IN")} times`);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default async function ProblemsPage({ searchParams }: { searchParams: Promise<{ show?: string; q?: string }> }) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const fixed = sp.show === "fixed", q = (sp.q ?? "").trim().slice(0, 100);
  const [{ rows, open }, settings, job] = await Promise.all([listProblems({ fixed, q }), getPlatformSettings(), dailyJobState()]);
  const timeZone = settings.defaultTimeZone, email = emailStatus();
  const tab = (label: string, href: string, on: boolean) => (
    <Link href={href} aria-current={on ? "page" : undefined} className={cn("rounded-lg px-3 py-1.5 text-sm font-medium", on ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground")}>
      {label}
    </Link>
  );

  return (
    <>
      <PageHeader
        title="Problems"
        description="What failed on the site, newest first. The same failure is listed once and counted. Names, amounts and addresses are taken out before anything is kept."
        actions={
          <InlineAction action={testAlertAction} variant="outline">
            Send a test alert
          </InlineAction>
        }
      />
      <DailyJobLate timeZone={timeZone} />
      {!settings.alertsEnabled ? (
        <Alert variant="warning" title="Alerts are off" className="mb-6">
          Problems are listed here, but nobody gets an email.{" "}
          <Link href="/admin/settings" className="font-medium text-foreground underline underline-offset-2">
            Turn alerts on
          </Link>
        </Alert>
      ) : (
        email.transport === "none" && (
          <Alert variant="warning" title="Alerts can't be sent" className="mb-6">
            {email.note} Problems are still listed here.
          </Alert>
        )
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Problems" className="flex gap-1">
          {tab(`Open (${open})`, "/admin/problems", !fixed && !q)}
          {tab("Fixed", "/admin/problems?show=fixed", fixed && !q)}
        </nav>
        <form className="flex w-full gap-2 sm:w-auto">
          <Input name="q" defaultValue={q} maxLength={100} placeholder="Reference or words" aria-label="Find a problem by its reference or words" className="sm:w-64" />
          <Button type="submit" variant="outline" size="icon" aria-label="Search">
            <Search />
          </Button>
        </form>
      </div>

      {rows.length === 0 ? (
        <Card>
          {q ? (
            <EmptyState icon={SearchX} title="Nothing found" description="Check the reference, or search for a word from the message." />
          ) : fixed ? (
            <EmptyState icon={CircleCheck} title="Nothing marked as fixed" description="Problems you mark as fixed are kept here for 90 days." />
          ) : (
            <EmptyState icon={CircleCheck} title="No open problems" description="When a page, a save, an email or the daily job fails, it appears here and you get an email." />
          )}
        </Card>
      ) : (
        <ul className="space-y-4">
          {rows.map((p) => (
            <li key={p.id} id={p.id} className="scroll-mt-24 target:*:ring-2 target:*:ring-primary">
              <Card className="space-y-3 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
                      {PROBLEM_WHAT[p.source as ProblemSource] ?? "Something failed"}
                      {p.status === "FIXED" ? <Badge variant="success">Fixed</Badge> : p.fixedAt ? <Badge variant="danger">Came back</Badge> : null}
                    </h2>
                    <p className="mt-1 text-sm break-words">{p.message}</p>
                  </div>
                  <InlineAction action={markProblemAction.bind(null, p.id, p.status !== "FIXED")} variant="outline">
                    {p.status === "FIXED" ? "Open again" : "Mark as fixed"}
                  </InlineAction>
                </div>
                <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
                  <Fact label="How often">{times(p.count)}</Fact>
                  <Fact label="Last time">{formatDateTime(p.lastAt, timeZone)}</Fact>
                  <Fact label="First time">{formatDateTime(p.firstAt, timeZone)}</Fact>
                  {p.workspace && (
                    <Fact label="Last in">
                      <Link href={`/admin/workspaces/${p.workspace.id}`} className="font-medium text-primary hover:underline">
                        {p.workspace.name}
                      </Link>
                    </Fact>
                  )}
                  {p.person && <Fact label="Last for">{p.person}</Fact>}
                  {p.path && <Fact label="Where">{p.path}</Fact>}
                  {p.digest && <Fact label="Reference">{p.digest}</Fact>}
                  {p.fixedAt && <Fact label="Marked as fixed">{`${formatDateTime(p.fixedAt, timeZone)}${p.fixedByName ? ` by ${p.fixedByName}` : ""}`}</Fact>}
                  {p.version && <Fact label="Version">{p.version}</Fact>}
                </dl>
                {p.detail && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground hover:text-foreground">For the developer</summary>
                    <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-muted p-3 text-xs">{p.detail}</pre>
                  </details>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
      {rows.length === 100 && <p className="mt-4 text-sm text-muted-foreground">Only the latest 100 are shown.</p>}

      {job.at && !job.late && (
        <p className="mt-6 text-sm text-muted-foreground">
          The daily job last ran on {formatDateTime(job.at, timeZone)}
          {job.record && `: ${[count(job.record.invoices, "invoice made", "invoices made"), count(job.record.summaries, "summary sent", "summaries sent"), count(job.record.approvals ?? 0, "approval email", "approval emails"), count(job.record.backups, "backup made", "backups made"), count(job.record.copies ?? 0, "copied outside the site", "copied outside the site"), count(job.record.failed, "failure", "failures")].join(", ")}`}.
        </p>
      )}
      <p className="mt-2 text-sm text-muted-foreground">If the database itself is out of reach, nothing can be recorded or sent. Vercel&apos;s own log shows those times.</p>
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}
