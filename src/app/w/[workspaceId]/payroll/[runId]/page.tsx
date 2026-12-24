import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, FileText, Landmark, Mail, Pencil, Printer } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate, isoDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { payRunView } from "@/lib/accounting/payroll";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RUN_STATUS } from "../tabs";
import { DraftActions, LineForm, PaymentForm } from "./run-forms";

export const metadata = { title: "Pay run" };

export default async function PayRun({ params, searchParams }: { params: Promise<{ workspaceId: string; runId: string }>; searchParams: Promise<{ line?: string }> }) {
  const { workspaceId: ws, runId } = await params;
  const { line: editLine } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const run = await payRunView(ctx, runId);
  if (!run) notFound();
  const cur = ctx.workspace.defaultCurrency;
  const money = (v: string) => formatMoney(v, cur, { decimals: true });
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const draft = run.status === "DRAFT";
  const editing = draft && editLine ? run.lines.find((l) => l.id === editLine) : null;
  // Banks first: salaries are rarely paid in cash.
  const accounts =
    run.status === "POSTED"
      ? await prisma.account.findMany({ where: { workspaceId: ws, isActive: true, subtype: { in: ["BANK", "CASH", "WALLET"] } }, orderBy: [{ subtype: "asc" }, { name: "asc" }], select: { id: true, name: true } })
      : [];
  const t = run.totals;
  const deductions = dec(t.gross).minus(t.net).toFixed(2);
  const employerCost = dec(t.gross).plus(t.pfEmployer).plus(t.pfAdmin).plus(t.edli).plus(t.esiEmployer).toFixed(2);
  const file = (kind: string) => `/api/w/${ws}/payroll/${runId}?kind=${kind}`;
  const status = RUN_STATUS[run.status];

  return (
    <>
      <Link href={`/w/${ws}/payroll`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Pay runs
      </Link>
      <PageHeader
        title={`Salaries for ${run.label}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge variant={status.variant}>{status.label}</Badge>
            {run.entry && !draft && (
              <Link href={`/w/${ws}/transactions/${run.entry.id}`} className="text-primary hover:underline">
                Entry {run.entry.number}
              </Link>
            )}
            <span>Started by {run.createdByName}</span>
          </span>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {run.status === "POSTED" && (
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${ws}/payroll/${runId}/payslips`}>
                  <Mail /> Email payslips
                </Link>
              </Button>
            )}
            <Button asChild variant="outline" size="sm">
              <Link href={`/print/${ws}/payslip/${runId}`} target="_blank">
                <Printer /> Payslips
              </Link>
            </Button>
          </div>
        }
      />

      {run.problems.length > 0 && (
        <Alert variant="warning" title="Check before filing" className="mb-4">
          <ul className="list-disc space-y-0.5 pl-4">
            {run.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
      )}
      {run.status === "APPROVAL" && (
        <Alert variant="info" className="mb-4">
          The salary entry is waiting for approval. Payments can be recorded once it is approved and posted.
        </Alert>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          ["Employees", String(run.lines.length)],
          ["Gross pay", money(t.gross)],
          ["Deductions", money(deductions)],
          ["Net pay", money(t.net)],
          ["Cost to the company", money(employerCost)],
        ].map(([k, v]) => (
          <Card key={k} className="p-4">
            <p className="text-xs text-muted-foreground">{k}</p>
            <p className="mt-1 text-lg font-semibold tabular">{v}</p>
          </Card>
        ))}
      </div>

      {editing && <LineForm key={editing.id} workspaceId={ws} runId={runId} line={editing} components={run.components} currency={cur} />}

      <Card className="mb-6 min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Salary register</CardTitle>
          <CardDescription>{draft ? "Choose an employee to enter days without pay, overtime, recoveries or a different TDS." : "As posted."}</CardDescription>
        </CardHeader>
        <div className="overflow-x-auto">
          <Table className="min-w-[760px]">
            <THead>
              <TR>
                <TH className="min-w-48 pl-6">Employee</TH>
                <TH className="text-right">Paid days</TH>
                <TH className="text-right">Gross</TH>
                <TH className="text-right">PF</TH>
                <TH className="text-right">ESI</TH>
                <TH className="text-right">PT</TH>
                <TH className="text-right">TDS</TH>
                <TH className="text-right">Other</TH>
                <TH className="pr-6 text-right">Net pay</TH>
              </TR>
            </THead>
            <TBody>
              {run.lines.map((l) => (
                <TR key={l.id} className={l.id === editing?.id ? "bg-primary/5" : undefined}>
                  <TD className="pl-6">
                    {draft ? (
                      <Link href={`/w/${ws}/payroll/${runId}?line=${l.id}`} className="inline-flex items-center gap-1 font-medium text-primary hover:underline" scroll={false}>
                        {l.name} <Pencil className="h-3 w-3" />
                      </Link>
                    ) : (
                      <Link href={`/print/${ws}/payslip/${runId}?line=${l.id}`} target="_blank" className="font-medium text-primary hover:underline" title="Payslip">
                        {l.name}
                      </Link>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {l.code}
                      {l.designation ? ` · ${l.designation}` : ""}
                      {l.earnings.filter((e) => e.componentId.startsWith("extra:")).map((e) => (
                        <span key={e.componentId + e.name} className="block">
                          Includes {e.name.toLowerCase()} {money(e.amount)}
                        </span>
                      ))}
                    </span>
                  </TD>
                  <TD className="text-right tabular">
                    {l.paidDays.replace(/\.0$/, "")}
                    <span className="text-muted-foreground">/{l.days}</span>
                  </TD>
                  <TD className="text-right tabular">{money(l.gross)}</TD>
                  <TD className="text-right tabular">{money(l.pfEmployee)}</TD>
                  <TD className="text-right tabular">{money(l.esiEmployee)}</TD>
                  <TD className="text-right tabular">{money(l.pt)}</TD>
                  <TD className="text-right tabular">{money(l.tds)}</TD>
                  <TD className="text-right tabular">{money(l.other)}</TD>
                  <TD className="pr-6 text-right font-medium tabular">{money(l.net)}</TD>
                </TR>
              ))}
              <TR className="bg-muted/50 font-semibold">
                <TD className="pl-6">Total</TD>
                <TD />
                <TD className="text-right tabular">{money(t.gross)}</TD>
                <TD className="text-right tabular">{money(t.pfEmployee)}</TD>
                <TD className="text-right tabular">{money(t.esiEmployee)}</TD>
                <TD className="text-right tabular">{money(t.pt)}</TD>
                <TD className="text-right tabular">{money(t.tds)}</TD>
                <TD className="text-right tabular">{money(t.other)}</TD>
                <TD className="pr-6 text-right tabular">{money(t.net)}</TD>
              </TR>
            </TBody>
          </Table>
        </div>
        <CardContent className="border-t pt-4 text-sm text-muted-foreground">
          Employer&apos;s share: PF and pension {money(t.pfEmployer)}, PF admin and EDLI {money(dec(t.pfAdmin).plus(t.edli).toFixed(2))}, ESI {money(t.esiEmployer)}.
        </CardContent>
      </Card>

      <div className="grid items-start gap-6 lg:grid-cols-2 2xl:grid-cols-3">
        {draft && (
          <DraftActions workspaceId={ws} runId={runId} label={run.label} defaultDate={run.defaultDate} minDate={`${run.month}-01`} maxDate={today} canPost={ctx.permissions.has("TRANSACTION_CREATE")} total={money(t.gross)} />
        )}

        <Card>
          <CardHeader>
            <CardTitle>Owed for the month</CardTitle>
            <CardDescription>PF and ESI are due by the 15th of the next month; TDS by the 7th (30 April for March).</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ul className="divide-y text-sm">
              {run.heads.map((h) => (
                <li key={h.head} className="flex items-start justify-between gap-3 py-2">
                  <span>
                    <span className="font-medium">{h.label}</span>
                    {h.dueDate && (
                      <span className={`block text-xs ${h.late ? "text-expense" : "text-muted-foreground"}`}>
                        {h.late ? "Overdue since " : "Due "}
                        {formatDate(h.dueDate)}
                      </span>
                    )}
                  </span>
                  <span className="text-right tabular">
                    {money(h.due)}
                    {dec(h.paid).gt(0) && <span className="block text-xs text-muted-foreground">{dec(h.left).gt(0) ? `${money(h.left)} left` : "Paid"}</span>}
                  </span>
                </li>
              ))}
            </ul>
            {run.status === "POSTED" && run.heads.some((h) => h.head === "NET" && dec(h.left).gt(0)) && (
              <Button asChild className="w-full">
                <Link href={`/w/${ws}/payroll/${runId}/bank`}>
                  <Landmark /> Pay salaries through the bank
                </Link>
              </Button>
            )}
            {run.status === "POSTED" &&
              (accounts.length ? (
                <PaymentForm workspaceId={ws} runId={runId} heads={run.heads} accounts={accounts} today={today} minDate={run.entry ? isoDate(run.entry.date) : `${run.month}-01`} currency={cur} />
              ) : (
                <p className="text-sm text-muted-foreground">Add a bank or cash account to record payments.</p>
              ))}
            {run.payments.length > 0 && (
              <ul className="space-y-1 border-t pt-3 text-sm">
                {run.payments.map((p) => (
                  <li key={p.id} className={`flex items-center justify-between gap-2 ${p.live ? "" : "opacity-60"}`}>
                    <Link href={`/w/${ws}/transactions/${p.entry.id}`} className="text-primary hover:underline">
                      Entry {p.entry.number} · {run.heads.find((h) => h.head === p.head)?.label ?? p.head}
                    </Link>
                    <span className="flex items-center gap-2 tabular">
                      {money(p.amount)}
                      {p.entry.status !== "POSTED" && <StatusBadge status={p.entry.status} />}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Files</CardTitle>
            <CardDescription>
              {run.pt.state
                ? `Professional tax for ${run.pt.state}: ${run.pt.slabs.length ? run.pt.slabs.map((s) => `${s.count} × ${money(s.amount)}`).join(", ") : "none this month"}.`
                : "No professional tax state is set."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            <Button asChild variant="outline" className="h-auto min-h-9 justify-start whitespace-normal py-2 text-left">
              <a href={file("ecr")} download>
                <Download /> PF return (ECR) for the EPFO portal
              </a>
            </Button>
            <Button asChild variant="outline" className="h-auto min-h-9 justify-start whitespace-normal py-2 text-left">
              <a href={file("esi")} download>
                <Download /> ESI contributions (CSV in the ESIC upload columns)
              </a>
            </Button>
            <Button asChild variant="outline" className="h-auto min-h-9 justify-start whitespace-normal py-2 text-left">
              <a href={file("register")} download>
                <FileText /> Salary register (CSV)
              </a>
            </Button>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
