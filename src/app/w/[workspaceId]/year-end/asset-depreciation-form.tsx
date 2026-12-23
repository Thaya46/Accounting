"use client";

import * as React from "react";
import Link from "next/link";
import { dec, formatMoney } from "@/lib/money";
import type { AssetYearRow } from "@/lib/accounting/fixed-assets";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Alert } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { ActionResult } from "@/lib/action-result";

const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;

export function AssetDepreciationForm({ action, rows, yearEnd, workspaceId, currency }: { action: (prev: ActionResult, data: FormData) => Promise<ActionResult>; rows: AssetYearRow[]; yearEnd: string; workspaceId: string; currency: string }) {
  const [typed, setTyped] = React.useState<Record<string, string>>({});
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const amountOf = (r: AssetYearRow) => typed[r.assetId] ?? r.amount;
  const wrong = (r: AssetYearRow) => !AMOUNT.test(amountOf(r)) || dec(amountOf(r)).gt(r.limit);
  const total = rows.reduce((s, r) => s.plus(AMOUNT.test(amountOf(r)) ? dec(amountOf(r)) : 0), dec(0));
  const missing = rows.filter((r) => r.missing);

  return (
    <ActionForm action={action} customMessage className="space-y-4">
      <input type="hidden" name="rows" value={JSON.stringify(rows.map((r) => ({ assetId: r.assetId, amount: amountOf(r) })))} />
      {missing.length > 0 && (
        <div className="px-6">
          <Alert variant="warning">
            Depreciation for {missing[0].missing} isn&apos;t on {missing.length === 1 ? missing[0].code : `${missing.length} assets, like ${missing[0].code}`} yet. Book that year first. If it was booked before the asset was in the register, enter it on the asset as depreciation so far.
          </Alert>
        </div>
      )}
      <Table>
        <THead>
          <TR>
            <TH className="min-w-44 pl-6">Asset</TH>
            <TH>Ledger</TH>
            <TH className="text-right">Opening</TH>
            <TH className="text-right">Added</TH>
            <TH className="w-36 pr-6 text-right">Depreciation</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.assetId} className="align-top">
              <TD className="pl-6">
                <Link href={`/w/${workspaceId}/assets/${r.assetId}`} className="font-medium hover:underline">
                  {r.name}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {r.code} · {r.terms}
                  {r.note && ` · ${r.note}`}
                </p>
              </TD>
              <TD className="text-muted-foreground">{r.ledger}</TD>
              <TD className="text-right whitespace-nowrap tabular">{money(r.opening)}</TD>
              <TD className="text-right whitespace-nowrap tabular">{money(r.added)}</TD>
              <TD className="pr-6 text-right">
                <input
                  aria-label={`Depreciation on ${r.name} (${r.code})`}
                  inputMode="decimal"
                  value={amountOf(r)}
                  onChange={(e) => {
                    const v = e.target.value.replace(/,/g, "").trim();
                    setTyped((p) => ({ ...p, [r.assetId]: v }));
                  }}
                  className="h-8 w-32 rounded-lg border border-input bg-card px-2 text-right text-sm tabular aria-invalid:border-expense"
                  aria-invalid={wrong(r)}
                />
              </TD>
            </TR>
          ))}
          <TR>
            <TD className="pl-6 font-semibold" colSpan={4}>
              Total, posted on {yearEnd}
            </TD>
            <TD className="pr-6 text-right font-semibold whitespace-nowrap tabular">{money(total.toFixed(2))}</TD>
          </TR>
        </TBody>
      </Table>
      <div className="flex flex-wrap items-center gap-3 px-6 pb-2">
        <SubmitButton disabled={rows.some(wrong) || missing.length > 0 || !total.gt(0)}>Book depreciation</SubmitButton>
        <p className="text-xs text-muted-foreground">One journal: Dr Depreciation, Cr each asset ledger. The amount is kept on each asset.</p>
      </div>
      <div className="px-6">
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
