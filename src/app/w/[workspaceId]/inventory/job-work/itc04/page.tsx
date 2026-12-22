import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { registrations as listRegistrations } from "@/lib/accounting/gst-register";
import { GOODS_LABEL, itc04, itc04BackCsv, itc04Period, itc04SentCsv } from "@/lib/accounting/job-work";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ReportActions } from "@/components/reports/report-actions";
import { qtyText } from "../../format";

export const metadata = { title: "ITC-04" };

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ period?: string; reg?: string }> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const currency = ctx.workspace.defaultCurrency;
  // GST years run April to March whatever the books' year.
  const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0);
  const options = [y, y - 1].flatMap((year) => [`${year}-H2`, `${year}-H1`, `${year}`]).map((k) => itc04Period(k)!);
  const current = `${y}-${Number(today.slice(5, 7)) >= 4 && Number(today.slice(5, 7)) <= 9 ? "H1" : "H2"}`;
  const period = itc04Period(sp.period ?? "") ?? itc04Period(current)!;
  const regs = await listRegistrations(workspaceId);
  const reg = regs.find((r) => r.id === sp.reg) ?? regs[0];
  const data = reg ? await itc04(workspaceId, reg.id, period) : null;
  const slug = `${reg?.gstin ?? "itc04"}-${period.key}`;

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/job-work`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Job work
      </Link>
      <PageHeader
        title="ITC-04: goods sent for job work"
        description="What you sent to job workers and what came back, for the GST return of job work. Half-yearly if last year's turnover was over ₹5 crore, otherwise yearly; due on the 25th after the period."
      />
      <form className="mb-4 flex flex-wrap items-end gap-3 print:hidden" action={`/w/${workspaceId}/inventory/job-work/itc04`}>
        <label className="space-y-1.5">
          <span className="text-sm font-medium">Period</span>
          <NativeSelect name="period" defaultValue={period.key}>
            {options.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        {regs.length > 1 && (
          <label className="space-y-1.5">
            <span className="text-sm font-medium">GSTIN</span>
            <NativeSelect name="reg" defaultValue={reg?.id}>
              {regs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.gstin} · {r.legalName}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        <Button type="submit" variant="outline">Show</Button>
      </form>

      {!reg || !data ? (
        <Card>
          <EmptyState title="No GST registration" description="ITC-04 is filed by a registered principal. Add your GSTIN under GST first." />
        </Card>
      ) : (
        <>
          <Alert className="mb-4" title={`${period.label} · due ${formatDate(period.due)}`}>
            File it on the GST portal under Returns → ITC Forms → ITC-04, or prepare it in the GST offline tool: each download below has the columns of its sheet, ready to copy and paste. Check the columns against the version of the tool you use. Goods received back from a different job worker (table 5B) or sold from a job worker&apos;s premises (table 5C) aren&apos;t recorded here yet: add those in the tool.
          </Alert>
          <Card className="mb-6 min-w-0 overflow-hidden">
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>Table 4: sent for job work</CardTitle>
                <CardDescription>{data.sent.length ? `${data.sent.length} ${data.sent.length === 1 ? "line" : "lines"} on challans dated in the period.` : "No challans dated in the period."}</CardDescription>
              </div>
              {data.sent.length > 0 && <ReportActions filename={`itc04-table4-${slug}.csv`} rows={itc04SentCsv(data.sent)} printable={false} />}
            </CardHeader>
            {data.sent.length > 0 && (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Job worker</TH>
                    <TH>Challan</TH>
                    <TH>Goods</TH>
                    <TH className="text-right">Quantity</TH>
                    <TH className="text-right">Taxable value</TH>
                    <TH className="pr-6 text-right">Rate</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.sent.map((r, i) => (
                    <TR key={i}>
                      <TD className="pl-6 font-mono text-xs">{r.gstin || r.state || "—"}</TD>
                      <TD className="whitespace-nowrap">
                        <Link className="text-primary hover:underline" href={`/w/${workspaceId}/inventory/job-work/${r.journalId}`}>
                          {r.challan}
                        </Link>
                        <span className="block text-xs text-muted-foreground">{formatDate(r.date)}</span>
                      </TD>
                      <TD>
                        {r.description}
                        <span className="block text-xs text-muted-foreground">{GOODS_LABEL[r.goodsType]}</span>
                      </TD>
                      <TD className="text-right tabular">{qtyText(r.qty, r.uqc)}</TD>
                      <TD className="text-right tabular">{formatMoney(r.value, currency, { decimals: true })}</TD>
                      <TD className="pr-6 text-right text-xs tabular">{r.igst !== "0" ? `IGST ${r.igst}%` : `CGST ${r.cgst}% + SGST ${r.sgst}%`}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>Table 5A: received back</CardTitle>
                <CardDescription>{data.back.length ? `${data.back.length} ${data.back.length === 1 ? "line" : "lines"} received in the period, with losses and wastes.` : "Nothing received back in the period."}</CardDescription>
              </div>
              {data.back.length > 0 && <ReportActions filename={`itc04-table5a-${slug}.csv`} rows={itc04BackCsv(data.back)} printable={false} />}
            </CardHeader>
            {data.back.length > 0 && (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Job worker</TH>
                    <TH>Sent on</TH>
                    <TH>Their challan</TH>
                    <TH>Goods received</TH>
                    <TH className="text-right">Quantity</TH>
                    <TH className="pr-6 text-right">Losses and wastes</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.back.map((r, i) => (
                    <TR key={i}>
                      <TD className="pl-6 font-mono text-xs">{r.gstin || r.state || "—"}</TD>
                      <TD className="whitespace-nowrap">
                        {r.challan}
                        <span className="block text-xs text-muted-foreground">{r.challanDate ? formatDate(r.challanDate) : ""}</span>
                      </TD>
                      <TD className="whitespace-nowrap">
                        {r.workerChallan || "—"}
                        <span className="block text-xs text-muted-foreground">{r.workerChallanDate ? formatDate(r.workerChallanDate) : ""}</span>
                      </TD>
                      <TD>
                        {r.description}
                        <span className="block text-xs text-muted-foreground">{r.nature}</span>
                      </TD>
                      <TD className="text-right tabular">{qtyText(r.qty, r.uqc)}</TD>
                      <TD className="pr-6 text-right tabular">{r.wasteQty ? qtyText(r.wasteQty, r.wasteUqc) : "—"}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </>
      )}
    </>
  );
}
