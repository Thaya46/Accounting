import { GitCompareArrows } from "lucide-react";
import type { VersionView } from "@/lib/accounting/alter";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

/** A posted voucher's earlier versions: what changed each time, who changed it and why, and what it was. */
export function VersionHistory({ versions, currency, timeZone }: { versions: VersionView[]; currency: string; timeZone: string }) {
  if (!versions.length) return null;
  const newest = [...versions].reverse();
  return (
    <Card id="changes">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <GitCompareArrows className="h-4 w-4 text-primary" /> Changes
        </CardTitle>
        <CardDescription>
          Altered {versions.length === 1 ? "once" : `${versions.length} times`}. Each earlier version stays in the books with the entry that cancelled it, on its own date, so
          earlier reports can be traced. They are left out of ledger lists because they net to nothing.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {newest.map((v) => (
          <section key={v.version} className="space-y-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <p className="font-medium">
                Version {v.version} → {v.version + 1}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatDateTime(v.alteredAt, timeZone)} · {v.alteredBy}
              </p>
            </div>
            <p className="text-sm">
              <span className="text-muted-foreground">Reason: </span>
              {v.reason}
            </p>
            {v.changes.length > 0 && (
              <Table>
                <THead>
                  <TR>
                    <TH>What</TH>
                    <TH>Before</TH>
                    <TH>After</TH>
                  </TR>
                </THead>
                <TBody>
                  {v.changes.map((c, i) => (
                    <TR key={i}>
                      <TD className="font-medium">{c.label}</TD>
                      <TD className="tabular text-muted-foreground">{c.before}</TD>
                      <TD className="tabular">{c.after}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">
                Version {v.version} as it was: entry #{v.entry.number} of {formatDate(v.entry.date)}
              </summary>
              <div className="mt-2 space-y-3">
                <Table>
                  <THead>
                    <TR>
                      <TH>Ledger</TH>
                      <TH className="text-right">Debit</TH>
                      <TH className="text-right">Credit</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {v.entry.lines.map((l, i) => (
                      <TR key={i}>
                        <TD>
                          {l.account}
                          {l.description && <span className="block text-xs text-muted-foreground">{l.description}</span>}
                        </TD>
                        <TD className="tabular text-right">{Number(l.debit) ? formatMoney(l.debit, currency, { decimals: true }) : ""}</TD>
                        <TD className="tabular text-right">{Number(l.credit) ? formatMoney(l.credit, currency, { decimals: true }) : ""}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                {v.documents && v.documents.lines.length > 0 && (
                  <Table>
                    <THead>
                      <TR>
                        <TH>Item</TH>
                        <TH className="text-right">Qty</TH>
                        <TH className="text-right">Rate</TH>
                        <TH className="text-right">Taxable</TH>
                        <TH className="text-right">GST</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {v.documents.lines.map((l, i) => (
                        <TR key={i}>
                          <TD>{l.description}</TD>
                          <TD className="tabular text-right">
                            {l.qty} {l.unit}
                          </TD>
                          <TD className="tabular text-right">{formatMoney(l.rate, currency, { decimals: true })}</TD>
                          <TD className="tabular text-right">{formatMoney(l.taxable, currency, { decimals: true })}</TD>
                          <TD className="tabular text-right">{l.gstRate}%</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                )}
              </div>
            </details>
          </section>
        ))}
      </CardContent>
    </Card>
  );
}
