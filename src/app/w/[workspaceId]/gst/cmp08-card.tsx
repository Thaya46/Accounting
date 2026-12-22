import Link from "next/link";
import { cmp08, cmp08Due, COMPOSITION_SCHEMES, quarterLabel, quarterRange, type CompositionScheme } from "@/lib/accounting/composition";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { bookCmp08Action, saveCmp08EcoAction } from "./actions";

const halves = (tax: string) => {
  const cgst = dec(tax).div(2).toDecimalPlaces(2);
  return { cgst: cgst.toFixed(2), sgst: dec(tax).minus(cgst).toFixed(2) };
};

const inr = (v: string) => formatMoney(v, "INR", { decimals: true });

/** Form CMP-08 for a composition registration: the quarter's turnover, the tax on it, and reverse-charge tax. */
export async function Cmp08Card({ ws, registration, quarter, today, canBook }: {
  ws: string;
  registration: { id: string; gstin: string; scheme: string; compositionRate: string | null };
  quarter: string;
  today: string;
  canBook: boolean;
}) {
  const data = await cmp08(ws, registration, quarter);
  if (!data) return null;
  const scheme = COMPOSITION_SCHEMES[data.scheme as CompositionScheme];
  const label = quarterLabel(quarter);
  const { end } = quarterRange(quarter);
  const over = end.toISOString().slice(0, 10) <= today;
  const rcmTax = dec(data.rcm.igst).plus(data.rcm.cgst).plus(data.rcm.sgst);
  const rcmRow = { item: "2", detail: "Inward supplies under reverse charge, including import of services", value: data.rcm.taxable, igst: data.rcm.igst, cgst: data.rcm.cgst, sgst: data.rcm.sgst };
  const at = `${scheme.label.toLowerCase()} at ${Number(data.rate)}%${scheme.taxableOnly ? ", on taxable sales" : ""}`;
  // From October to December 2026, row 1 is split into goods, services, and services through an e-commerce operator (notification 05/2026-CT).
  const rows: { item: string; detail: string; value: string; igst: string; cgst: string; sgst: string }[] = data.split
    ? [
        { item: "1", detail: `Outward supplies of goods, including exempt (${at})`, value: data.split.goods.value, igst: "0.00", ...halves(data.split.goods.tax) },
        { item: "1(a)", detail: "Outward supplies of services, including exempt, except those through an e-commerce operator who pays the tax (section 9(5))", value: data.split.services.value, igst: "0.00", ...halves(data.split.services.tax) },
        { item: "1(b)", detail: "Services through an e-commerce operator who pays the tax (section 9(5)): in turnover, no tax here", value: data.split.eco.value, igst: "0.00", cgst: "0.00", sgst: "0.00" },
        rcmRow,
      ]
    : [{ item: "1", detail: `Outward supplies, including exempt (${at})`, value: data.turnover, igst: "0.00", cgst: data.cgst, sgst: data.sgst }, rcmRow];
  return (
    <Card className="overflow-hidden">
      <CardHeader className="sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle>CMP-08 for {label}</CardTitle>
          <CardDescription>
            {registration.gstin} is under the composition scheme: no GSTR-1 or GSTR-3B. Pay this statement by {formatDate(cmp08Due(quarter))}. Interest, if any, is added on the portal.
          </CardDescription>
        </div>
        {data.booked ? (
          <Badge variant="success" className="self-start">Booked</Badge>
        ) : (
          <Badge variant={over ? "warning" : "info"} className="self-start">{over ? "To book" : "Quarter running"}</Badge>
        )}
      </CardHeader>
      <Table>
        <THead>
          <TR>
            <TH className="pl-6">Row</TH>
            <TH className="text-right">Value</TH>
            <TH className="text-right">IGST</TH>
            <TH className="text-right">CGST</TH>
            <TH className="pr-6 text-right">SGST</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.item}>
              <TD className="pl-6">
                <span className="mr-1.5 text-xs text-muted-foreground tabular">{r.item}</span>
                {r.detail}
              </TD>
              <TD className="whitespace-nowrap text-right tabular">{inr(r.value)}</TD>
              <TD className="whitespace-nowrap text-right tabular">{inr(r.igst)}</TD>
              <TD className="whitespace-nowrap text-right tabular">{inr(r.cgst)}</TD>
              <TD className="whitespace-nowrap pr-6 text-right tabular">{inr(r.sgst)}</TD>
            </TR>
          ))}
          <TR>
            <TD className="pl-6 font-medium">
              <span className="mr-1.5 text-xs font-normal text-muted-foreground tabular">3</span>
              Tax payable ({data.split ? "1 + 1(a) + 2" : "1 + 2"})
            </TD>
            <TD />
            <TD className="whitespace-nowrap text-right font-medium tabular">{inr(data.rcm.igst)}</TD>
            <TD className="whitespace-nowrap text-right font-medium tabular">{inr(dec(data.cgst).plus(data.rcm.cgst).toFixed(2))}</TD>
            <TD className="whitespace-nowrap pr-6 text-right font-medium tabular">{inr(dec(data.sgst).plus(data.rcm.sgst).toFixed(2))}</TD>
          </TR>
        </TBody>
      </Table>
      <CardContent className="space-y-3 pt-4 text-sm text-muted-foreground">
        <p className="flex flex-wrap gap-x-6 gap-y-1">
          <span>
            Turnover: <span className="font-medium text-foreground tabular">{inr(data.turnover)}</span> from {data.documents} {data.documents === 1 ? "document" : "bills and notes"}
          </span>
          <span>
            Of which exempt goods (0%): <span className="font-medium text-foreground tabular">{inr(data.exempt)}</span>
          </span>
          <span>
            Tax base: <span className="font-medium text-foreground tabular">{inr(data.base)}</span> × {Number(data.rate)}% = <span className="font-medium text-foreground tabular">{inr(data.tax)}</span>
          </span>
          {dec(data.purchases.tax).gt(0) && (
            <span>
              GST paid on purchases: <span className="font-medium text-foreground tabular">{inr(data.purchases.tax)}</span>, part of their cost (no input credit)
            </span>
          )}
        </p>
        {rcmTax.gt(0) && <p>Reverse-charge tax is already in the books from the supplier bills; pay it in cash with this statement.</p>}
        {data.split && !data.booked && canBook && (
          <ActionForm action={saveCmp08EcoAction.bind(null, ws, registration.id, quarter)} className="flex flex-wrap items-end gap-3 rounded-lg border p-3">
            <label className="grid gap-1 text-xs font-medium text-foreground">
              Row 1(b): services sold through an e-commerce operator who pays their tax (section 9(5))
              <Input name="eco" defaultValue={dec(data.split.eco.value).isZero() ? "" : data.split.eco.value} placeholder="0.00" inputMode="decimal" className="h-8 w-40 tabular" />
            </label>
            <SubmitButton size="sm" variant="outline">Save</SubmitButton>
            <span className="basis-full text-xs">The books can&apos;t tell which sales went through an operator such as a food delivery app: enter their value for the quarter. It counts in turnover but is taken off the taxed services.</span>
          </ActionForm>
        )}
        {data.booked ? (
          <p>
            Composition tax booked:{" "}
            <Link href={`/w/${ws}/transactions/${data.booked.id}`} className="font-medium text-foreground underline-offset-4 hover:underline">
              entry #{data.booked.number}
            </Link>
            . Pay it from the Composition Tax Payable ledger.
          </p>
        ) : canBook && over && dec(data.tax).gt(0) ? (
          <ActionForm action={bookCmp08Action.bind(null, ws, registration.id, quarter)} className="flex flex-wrap items-center gap-3">
            <SubmitButton size="sm">Book {inr(data.tax)} composition tax</SubmitButton>
            <span className="text-xs">Debits Composition Tax and credits Composition Tax Payable on the quarter&apos;s last day.</span>
          </ActionForm>
        ) : !over ? (
          <p>Book the tax once the quarter ends.</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
