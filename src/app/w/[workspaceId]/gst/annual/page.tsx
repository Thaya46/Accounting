import Link from "next/link";
import { CalendarRange, Download } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { registrations } from "@/lib/accounting/gst-register";
import { fyLabel, gstr9Report, GSTR9_OPTIONAL_UPTO, type Gstr9Row } from "@/lib/accounting/gstr9";
import { cmp08, COMPOSITION_SCHEMES, isCompositionScheme, quarterLabel } from "@/lib/accounting/composition";
import { isService } from "@/lib/accounting/invoice-math";
import type { HsnRow } from "@/lib/accounting/gst-india";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { GstTabs } from "../tabs";
import { gstr9cReport } from "@/lib/accounting/gstr9c";
import { Gstr9cView } from "./gstr9c";

export const metadata = { title: "GST annual return" };

const inr = (v: string) => formatMoney(v, "INR", { decimals: true });

export default async function AnnualReturn({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ fy?: string; month?: string; registration?: string; form?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "SETTINGS_MANAGE", "DATA_EXPORT"]);
  const sp = await searchParams;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const fyOf = (m: string) => Number(m.slice(0, 4)) - (Number(m.slice(5, 7)) < 4 ? 1 : 0);
  // The last year that has ended is the one usually being filed.
  const current = fyOf(today.slice(0, 7));
  const fy = /^\d{4}$/.test(sp.fy ?? "") ? Number(sp.fy) : current - 1;
  const regs = await registrations(ws);
  const selected = regs.find((r) => r.id === sp.registration) ?? regs[0] ?? null;
  const composition = selected && isCompositionScheme(selected.scheme) ? selected : null;
  const form9c = sp.form === "9c" && selected && !composition;
  const reconciliation = form9c ? await gstr9cReport(ws, selected, fy) : null;
  const report = selected && !composition ? (reconciliation?.r9 ?? (await gstr9Report(ws, selected, fy))) : null;
  const quarters = composition ? await Promise.all([1, 2, 3, 4].map((q) => cmp08(ws, composition, `${fy}-Q${q}`))) : [];
  const canExport = ctx.permissions.has("DATA_EXPORT");
  const years = Array.from({ length: 6 }, (_, i) => current - i);

  return (
    <>
      <PageHeader
        title="GST annual return"
        description="GSTR-9 worked out from your books for a financial year: what you sold, the tax on it and the credit you took. Check it against your filed GSTR-1s and 3Bs, then fill the form on the portal."
        actions={
          <form className="flex flex-wrap items-center gap-2">
            {regs.length > 1 ? (
              <select name="registration" defaultValue={selected?.id ?? ""} aria-label="Registration" className="h-9 rounded-lg border border-input bg-card px-2 font-mono text-sm">
                {regs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.gstin}
                  </option>
                ))}
              </select>
            ) : (
              selected && <input type="hidden" name="registration" value={selected.id} />
            )}
            <input type="hidden" name="month" value={month} />
            {form9c && <input type="hidden" name="form" value="9c" />}
            <select name="fy" defaultValue={String(fy)} aria-label="Financial year" className="h-9 rounded-lg border border-input bg-card px-2 text-sm">
              {years.map((y) => (
                <option key={y} value={y}>
                  FY {fyLabel(y)}
                </option>
              ))}
            </select>
            <button className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted">View</button>
          </form>
        }
      />
      <GstTabs workspaceId={ws} current="ANNUAL" month={month} registration={selected?.id} />

      {!selected ? (
        <Card>
          <EmptyState icon={CalendarRange} title="Add your GST registration first" description="Annual returns are made per GSTIN. Add yours on the GSTR-1 and 3B page." />
        </Card>
      ) : composition ? (
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>GSTR-4 summary for FY {fyLabel(fy)}</CardTitle>
            <CardDescription>
              {composition.gstin} is under the composition scheme ({COMPOSITION_SCHEMES[composition.scheme as keyof typeof COMPOSITION_SCHEMES].label}): it files GSTR-4 once a year, by 30 June. Table 5 of GSTR-4 is the four CMP-08 statements below.
            </CardDescription>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Quarter</TH>
                <TH className="text-right">Turnover</TH>
                <TH className="text-right">Composition tax</TH>
                <TH className="text-right">Reverse-charge tax</TH>
                <TH className="pr-6 text-right">Purchases (with GST)</TH>
              </TR>
            </THead>
            <TBody>
              {quarters.map((q) =>
                q ? (
                  <TR key={q.quarter}>
                    <TD className="pl-6">{quarterLabel(q.quarter)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">{inr(q.turnover)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">{inr(q.tax)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">{inr(dec(q.rcm.igst).plus(q.rcm.cgst).plus(q.rcm.sgst).toFixed(2))}</TD>
                    <TD className="whitespace-nowrap pr-6 text-right tabular">{inr(dec(q.purchases.taxable).plus(q.purchases.tax).toFixed(2))}</TD>
                  </TR>
                ) : null,
              )}
            </TBody>
          </Table>
        </Card>
      ) : report && selected ? (
        <div className="space-y-6">
          <div className="inline-flex rounded-lg border bg-card p-0.5 text-sm" role="tablist" aria-label="Annual form">
            {[["", "GSTR-9"], ["9c", "GSTR-9C reconciliation"]].map(([key, name]) => (
              <Link key={key} role="tab" aria-selected={(key === "9c") === form9c}
                href={`/w/${ws}/gst/annual?${new URLSearchParams({ fy: String(fy), month, registration: selected.id, ...(key ? { form: key } : {}) })}`}
                className={cn("rounded-md px-3 py-1.5 font-medium", (key === "9c") === form9c ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {name}
              </Link>
            ))}
          </div>
          {reconciliation ? (
            <Gstr9cView ws={ws} registration={selected.id} gstin={selected.gstin} fy={fy} label={fyLabel(fy)} timeZone={ctx.workspace.timeZone} data={reconciliation}
              canManage={ctx.permissions.has("SETTINGS_MANAGE")} canExport={canExport} />
          ) : (<>
          <Alert variant={report.optional ? "info" : "warning"} title={report.optional ? "GSTR-9 is optional for you" : "GSTR-9 is due"}>
            Total turnover in the books for FY {report.label} is {inr(report.turnover)}.{" "}
            {report.optional
              ? `Businesses with aggregate turnover (across all GSTINs on the same PAN) up to ${inr(String(GSTR9_OPTIONAL_UPTO))} needn't file it.`
              : `It is due by 31 December after the year ends; above ₹5 crore a self-certified GSTR-9C reconciliation is needed too.`}
            {report.unreviewed.length > 0 && ` ${report.unreviewed.length} invoice${report.unreviewed.length === 1 ? "" : "s"} to registered customers still need reviewing on the GSTR-1 page (${report.unreviewed.slice(0, 5).join(", ")}${report.unreviewed.length > 5 ? "…" : ""}).`}
          </Alert>
          {canExport && (
            <div className="flex justify-end">
              <Button asChild variant="outline" size="sm">
                <a href={`/api/w/${ws}/gst/gstr9?${new URLSearchParams({ fy: String(fy), registration: selected.id })}`}>
                  <Download /> Download all tables (CSV)
                </a>
              </Button>
            </div>
          )}
          <RowsCard title="Table 4: supplies on which tax is payable" description="Sales, advances and reverse-charge purchases, as reported month by month in GSTR-1 and 3B." rows={report.table4} />
          <RowsCard title="Table 5: supplies on which tax is not payable" description="Exports and SEZ supplies without tax, and nil-rated or exempt sales." rows={report.table5} />
          <RowsCard title="Table 6: input tax credit" description="Credit on supplier bills and bills of entry under this GSTIN, less debit notes. Table 6A is the credit taken in your GSTR-3Bs: compare it with the sub-total here." rows={report.table6} />
          <RowsCard title="Table 7: credit reversed" description="Blocked credit and credit that can't be claimed from the bills, and the rule 37 and rule 42 reversals of the GSTR-3Bs filed in BIZACC." rows={report.table7} />
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Table 9: tax payable</CardTitle>
              <CardDescription>From 4N. How it was paid (cash or credit) comes from your GSTR-3Bs on the portal.</CardDescription>
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Tax</TH>
                  <TH className="pr-6 text-right">Payable</TH>
                </TR>
              </THead>
              <TBody>
                {report.table9.map((t) => (
                  <TR key={t.head}>
                    <TD className="pl-6 font-medium uppercase">{t.head}</TD>
                    <TD className="whitespace-nowrap pr-6 text-right tabular">{inr(t.payable)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>
          <HsnCard title="Table 17: HSN summary of outward supplies" rows={report.hsnOut} />
          <HsnCard title="Table 18: HSN summary of inward supplies" rows={report.hsnIn} note="Optional for most businesses." />
          <Alert title="Not worked out here">
            Amendments (4K, 4L, 5J, 5K), ITC reversals and reclaims (tables 7 and 6H), late fees and interest, demands and refunds (tables 15 and 16), and last year&apos;s transactions declared this year (tables 10 to 14).
            Enter those on the portal. See also the <Link href={`/w/${ws}/gst?registration=${selected.id}`} className="underline underline-offset-4">monthly GSTR-1 files</Link>.
          </Alert>
          </>)}
        </div>
      ) : null}
    </>
  );
}

function RowsCard({ title, description, rows }: { title: string; description: string; rows: Gstr9Row[] }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <Table>
        <THead>
          <TR>
            <TH className="pl-6">Row</TH>
            <TH className="text-right">Taxable value</TH>
            <TH className="text-right">IGST</TH>
            <TH className="text-right">CGST</TH>
            <TH className="pr-6 text-right">SGST</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.row} className={cn(r.total && "bg-muted/40")}>
              <TD className={cn("pl-6", r.total && "font-medium")}>
                <span className="mr-1.5 text-xs font-normal text-muted-foreground tabular">{r.row}</span>
                {r.description}
                {r.note && <span className="block text-xs text-muted-foreground">{r.note}</span>}
              </TD>
              {(["taxable", "igst", "cgst", "sgst"] as const).map((k, i) => (
                <TD key={k} className={cn("whitespace-nowrap text-right tabular", i === 3 && "pr-6", r.total && "font-medium", dec(r[k]).isZero() && "text-muted-foreground")}>
                  {inr(r[k])}
                </TD>
              ))}
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

function HsnCard({ title, rows, note }: { title: string; rows: HsnRow[]; note?: string }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>By HSN or SAC code, unit and rate, less credit or debit notes.{note ? ` ${note}` : ""}</CardDescription>
      </CardHeader>
      {rows.length ? (
        <Table>
          <THead>
            <TR>
              <TH className="pl-6">HSN/SAC</TH>
              <TH>Description</TH>
              <TH className="text-right">Quantity</TH>
              <TH className="text-right">Rate</TH>
              <TH className="text-right">Taxable value</TH>
              <TH className="pr-6 text-right">Tax</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={`${r.hsn}-${r.unit}-${r.rate}`}>
                <TD className="pl-6 font-mono text-xs">{r.hsn || "—"}</TD>
                <TD className="text-muted-foreground">{r.description}</TD>
                <TD className="whitespace-nowrap text-right tabular">{isService(r.hsn) ? "—" : `${Number(r.qty)} ${r.unit}`}</TD>
                <TD className="text-right tabular">{Number(r.rate)}%</TD>
                <TD className="whitespace-nowrap text-right tabular">{inr(r.taxable)}</TD>
                <TD className="whitespace-nowrap pr-6 text-right tabular">{inr(dec(r.igst).plus(r.cgst).plus(r.sgst).toFixed(2))}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      ) : (
        <CardContent className="text-sm text-muted-foreground">Nothing with item lines in this year.</CardContent>
      )}
    </Card>
  );
}
