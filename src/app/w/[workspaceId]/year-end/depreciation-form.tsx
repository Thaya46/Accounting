"use client";

import * as React from "react";
import { dec, formatMoney } from "@/lib/money";
import { depreciationAt, type AssetBases } from "@/lib/accounting/year-end-rules";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { ActionResult } from "@/lib/action-result";

type Row = { accountId: string; code: string; name: string; rate: string; suggested: boolean; bases: AssetBases; amount: string };

const RATE = /^\d{1,2}(\.\d{1,2})?$|^100$/;
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;

export function DepreciationForm({ action, rows, yearEnd }: { action: (prev: ActionResult, data: FormData) => Promise<ActionResult>; rows: Row[]; yearEnd: string }) {
  const [rates, setRates] = React.useState(() => Object.fromEntries(rows.map((r) => [r.accountId, r.rate])));
  // An amount typed by hand wins over the one worked out from the rate.
  const [typed, setTyped] = React.useState<Record<string, string>>({});
  const money = (v: string) => formatMoney(v, "INR", { decimals: true });
  const amountOf = (r: Row) => typed[r.accountId] ?? (RATE.test(rates[r.accountId] ?? "") ? depreciationAt(r.bases, rates[r.accountId]) : "0.00");
  const valid = rows.every((r) => RATE.test(rates[r.accountId] ?? "") && AMOUNT.test(amountOf(r)));
  const total = rows.reduce((s, r) => s.plus(AMOUNT.test(amountOf(r)) ? dec(amountOf(r)) : 0), dec(0));
  const payload = JSON.stringify(rows.map((r) => ({ accountId: r.accountId, rate: rates[r.accountId], amount: amountOf(r) })));

  return (
    <ActionForm action={action} customMessage className="space-y-4">
      <input type="hidden" name="rows" value={payload} />
      <Table>
        <THead>
          <TR>
            <TH className="pl-6">Asset</TH>
            <TH className="text-right">Opening</TH>
            <TH className="text-right">Added</TH>
            <TH className="text-right">Sold</TH>
            <TH className="w-24 text-right">Rate %</TH>
            <TH className="w-36 pr-6 text-right">Depreciation</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.accountId} className="align-top">
              <TD className="pl-6">
                <p className="font-medium">{r.name}</p>
                <p className="text-xs text-muted-foreground">
                  Book value {money(r.bases.bookValue)}
                  {r.suggested && " · rate suggested from the name"}
                </p>
              </TD>
              <TD className="text-right tabular">{money(r.bases.opening)}</TD>
              <TD className="text-right tabular">
                {money(dec(r.bases.additionsFull).plus(r.bases.additionsHalf).toFixed(2))}
                {dec(r.bases.additionsHalf).gt(0) && <p className="text-xs text-muted-foreground">{money(r.bases.additionsHalf)} at half rate</p>}
              </TD>
              <TD className="text-right tabular">{money(r.bases.disposals)}</TD>
              <TD className="text-right">
                <input
                  aria-label={`Rate for ${r.name}`}
                  inputMode="decimal"
                  value={rates[r.accountId] ?? ""}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setRates((p) => ({ ...p, [r.accountId]: v }));
                    setTyped(({ [r.accountId]: _drop, ...rest }) => rest);
                  }}
                  className="h-8 w-20 rounded-lg border border-input bg-card px-2 text-right text-sm tabular aria-invalid:border-expense"
                  aria-invalid={!RATE.test(rates[r.accountId] ?? "")}
                />
              </TD>
              <TD className="pr-6 text-right">
                <input
                  aria-label={`Depreciation on ${r.name}`}
                  inputMode="decimal"
                  value={amountOf(r)}
                  onChange={(e) => {
                    const v = e.target.value.replace(/,/g, "").trim();
                    setTyped((p) => ({ ...p, [r.accountId]: v }));
                  }}
                  className="h-8 w-32 rounded-lg border border-input bg-card px-2 text-right text-sm tabular aria-invalid:border-expense"
                  aria-invalid={!AMOUNT.test(amountOf(r)) || dec(AMOUNT.test(amountOf(r)) ? amountOf(r) : 0).gt(r.bases.bookValue)}
                />
              </TD>
            </TR>
          ))}
          <TR>
            <TD className="pl-6 font-semibold" colSpan={5}>
              Total, posted on {yearEnd}
            </TD>
            <TD className="pr-6 text-right font-semibold tabular">{money(total.toFixed(2))}</TD>
          </TR>
        </TBody>
      </Table>
      <div className="flex flex-wrap items-center gap-3 px-6 pb-2">
        <SubmitButton disabled={!valid || !total.gt(0)}>Book depreciation</SubmitButton>
        <p className="text-xs text-muted-foreground">One journal: Dr Depreciation, Cr each asset. The rates are kept for next year.</p>
      </div>
      <div className="px-6">
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
