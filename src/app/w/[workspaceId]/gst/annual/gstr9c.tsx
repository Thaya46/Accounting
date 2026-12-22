import { Download } from "lucide-react";
import { formatDateTime } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { Gstr9c, Line, TaxLine } from "@/lib/accounting/gstr9c";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { saveGstr9cAction } from "../actions";

const inr = (v: string) => formatMoney(v, "INR", { decimals: true });

/** GSTR-9C on the annual page: the four reconciliations, with the figures that are entered as fields. */
export function Gstr9cView({ ws, registration, gstin, fy, label, timeZone, data, canManage, canExport }: {
  ws: string; registration: string; gstin: string; fy: number; label: string; timeZone: string;
  data: { statement: Gstr9c; entries: Record<string, string | undefined>; saved: { by: string; at: Date } | null; required: boolean; r9: { turnover: string } };
  canManage: boolean; canExport: boolean;
}) {
  const c = data.statement;
  const field = (l: Line) =>
    l.key && canManage ? (
      <Input name={l.key} defaultValue={data.entries[l.key] ?? ""} placeholder={l.source && !data.entries[l.key] ? l.value : "0.00"} inputMode="decimal" aria-label={`${l.row} ${l.description}`} className="ml-auto h-8 w-36 text-right tabular" />
    ) : (
      inr(l.value)
    );
  const lines = (title: string, description: string, rows: Line[], reason?: { key: "r6" | "r8" | "r13"; table: string }) => (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <Table>
        <TBody>
          {rows.map((l) => (
            <TR key={l.row} className={cn(l.total && "bg-muted/40 font-medium")}>
              <TD className="w-14 pl-6 text-xs text-muted-foreground tabular">{l.row}</TD>
              <TD>
                {l.description}
                {l.sign && <span className="ml-1 text-xs text-muted-foreground">({l.sign})</span>}
                {l.source && <p className="text-xs text-muted-foreground">{l.source}</p>}
              </TD>
              <TD className={cn("whitespace-nowrap pr-6 text-right tabular", l.total && !dec(l.value).isZero() && l.row.match(/R$|G$|F$/) && "text-warning")}>{field(l)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {reason && (
        <CardContent className="border-t pt-4">
          <label className="text-sm font-medium" htmlFor={`g9c-${reason.key}`}>
            Table {reason.table}: reasons for any difference
          </label>
          <textarea id={`g9c-${reason.key}`} name={reason.key} defaultValue={c.reasons[reason.key]} disabled={!canManage} maxLength={500} rows={2} className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm" />
        </CardContent>
      )}
    </Card>
  );
  const taxRow = (l: TaxLine) => (
    <TR key={l.row} className={cn(l.total && "bg-muted/40 font-medium")}>
      <TD className="w-14 pl-6 text-xs text-muted-foreground tabular">{l.row}</TD>
      <TD>
        {l.description}
        {l.source && <p className="text-xs text-muted-foreground">{l.source}</p>}
      </TD>
      <TD className="whitespace-nowrap text-right tabular">{l.taxable === null ? "" : inr(l.taxable)}</TD>
      {(["igst", "cgst", "sgst"] as const).map((h) => (
        <TD key={h} className={cn("whitespace-nowrap text-right tabular last:pr-6", l.row === "9R" && !dec(l[h]).isZero() && "text-warning")}>{inr(l[h])}</TD>
      ))}
    </TR>
  );
  const toPay = Object.entries(c.toPay);
  const body = (
    <div className="space-y-6">
      <Alert variant={c.reconciled ? "success" : "warning"} title={c.reconciled ? "Everything reconciles" : "Some figures don't reconcile"}>
        {data.required ? "Your turnover is over ₹5 crore: file this self-certified statement with GSTR-9 by 31 December." : "GSTR-9C is needed only above ₹5 crore of aggregate turnover; this is still a useful check."}{" "}
        The books give the starting figures. Enter the audited accounts&apos; figures and adjustments in the fields, then copy the result into GSTN&apos;s GSTR-9C offline tool (it has no file import).
        {toPay.length > 0 && ` The books show more tax than was declared (${toPay.map(([h, v]) => `${h.toUpperCase()} ${inr(v!)}`).join(", ")}): pay it with DRC-03 and show it in Part V.`}
      </Alert>
      {lines("Table 5: turnover", "The audited accounts' turnover for this GSTIN, adjusted to the turnover declared in GSTR-9.", c.t5, { key: "r6", table: "6" })}
      {lines("Table 7: taxable turnover", "Turnover less exempt, zero-rated and reverse-charge supplies, against the taxable turnover by rate.", c.t7, { key: "r8", table: "8" })}
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle>Table 9: tax paid by rate</CardTitle>
          <CardDescription>Tax at each rate from the year&apos;s invoices, credit notes and advances, against the tax declared. Interest, late fee and penalty (9L to 9O) are entered in the tool.</CardDescription>
        </CardHeader>
        <Table>
          <THead>
            <TR>
              <TH className="pl-6">Row</TH>
              <TH>Rate</TH>
              <TH className="text-right">Taxable value</TH>
              <TH className="text-right">IGST</TH>
              <TH className="text-right">CGST</TH>
              <TH className="pr-6 text-right">SGST</TH>
            </TR>
          </THead>
          <TBody>{c.t9.map(taxRow)}</TBody>
        </Table>
        <CardContent className="border-t pt-4">
          <label className="text-sm font-medium" htmlFor="g9c-r10">Table 10: reasons for any difference</label>
          <textarea id="g9c-r10" name="r10" defaultValue={c.reasons.r10} disabled={!canManage} maxLength={500} rows={2} className="mt-1 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm" />
        </CardContent>
      </Card>
      {lines("Table 12: input tax credit", "Credit in the audited accounts against the credit claimed in the annual return.", c.t12, { key: "r13", table: "13" })}
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>
          GSTR-9C for {gstin}, FY {label}
          {data.saved && ` · figures saved by ${data.saved.by}, ${formatDateTime(data.saved.at, timeZone)}`}
        </span>
        {canExport && (
          <Button asChild variant="outline" size="sm">
            <a href={`/api/w/${ws}/gst/gstr9?${new URLSearchParams({ fy: String(fy), registration, form: "9c" })}`}>
              <Download /> Download GSTR-9C (CSV)
            </a>
          </Button>
        )}
      </div>
      {canManage ? (
        <ActionForm action={saveGstr9cAction.bind(null, ws, registration, fy)} className="space-y-4">
          {body}
          <div className="sticky bottom-4 flex justify-end">
            <SubmitButton>Save and work out again</SubmitButton>
          </div>
        </ActionForm>
      ) : (
        body
      )}
    </div>
  );
}
