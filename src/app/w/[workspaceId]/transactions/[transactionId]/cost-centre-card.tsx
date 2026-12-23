"use client";

import * as React from "react";
import { FolderKanban, PencilLine, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { CostAssignment, CostKind } from "@/lib/accounting/cost-splits";
import { dec, formatMoney } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { SegmentedControl } from "@/components/transactions/form-parts";
import { saveCostAction } from "./cost-actions";

type Row = { key: number; accountId: string; dimensionId: string; amount: string };
const AMOUNT = /^\d{1,14}(\.\d{1,2})?$/;
const PERCENT = /^(\d{1,3}(?:\.\d{1,2})?)\s*%$/;
const KINDS: CostKind[] = ["Cost centre", "Project"];

/** What this voucher counts towards: a project or cost centre for the whole of it, or its income and expenses split over several. */
export function CostCentreCard({ workspaceId, transactionId, currency, assignment: a, canEdit }: { workspaceId: string; transactionId: string; currency: string; assignment: CostAssignment; canEdit: boolean }) {
  const kinds = KINDS.filter((k) => a.dimensions.some((d) => d.kind === k));
  const [editing, setEditing] = React.useState<CostKind | null>(null);
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const name = (id: string | undefined) => a.dimensions.find((d) => d.id === id)?.name;
  const nothing = kinds.every((k) => !a.tags[k] && !a.splits.some((s) => s.kind === k));
  if (nothing && !canEdit) return null;

  return (
    <Card id="cost-centres">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FolderKanban className="h-4 w-4 text-primary" /> Projects and cost centres
        </CardTitle>
        <CardDescription>What this voucher&apos;s income and expenses count towards.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {editing ? (
          <Editor
            key={editing} kind={editing} kinds={kinds} onKind={setEditing} assignment={a} money={money} onClose={() => setEditing(null)}
            save={(whole, splits) => saveCostAction(workspaceId, transactionId, { kind: editing, whole, splits })}
          />
        ) : (
          <>
            {kinds.map((k) => {
              const splits = a.splits.filter((s) => s.kind === k);
              const ledgers = [...new Set(splits.map((s) => s.accountId))];
              return (
                <div key={k} className="space-y-1.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-muted-foreground">{k}</p>
                    {canEdit && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(k)} aria-label={`Change the ${k.toLowerCase()}`}>
                        <PencilLine /> {a.tags[k] || splits.length ? "Change" : "Assign or split"}
                      </Button>
                    )}
                  </div>
                  {!splits.length && <p>{name(a.tags[k]) ?? <span className="text-muted-foreground">Not assigned</span>}</p>}
                  {ledgers.map((id) => {
                    const ledger = a.ledgers.find((l) => l.accountId === id);
                    const mine = splits.filter((s) => s.accountId === id);
                    const left = dec(ledger?.amount ?? 0).minus(mine.reduce((s, x) => s.plus(x.amount), dec(0)));
                    return (
                      <div key={id} className="rounded-lg border px-3 py-2">
                        <p className="font-medium">{ledger?.name}</p>
                        <dl className="mt-1 space-y-0.5 text-muted-foreground">
                          {mine.map((s) => (
                            <div key={s.dimensionId} className="flex justify-between gap-3">
                              <dt>{name(s.dimensionId)}</dt>
                              <dd className="tabular text-foreground">{money(s.amount)}</dd>
                            </div>
                          ))}
                          {left.gt(0) && (
                            <div className="flex justify-between gap-3">
                              <dt>{name(a.tags[k]) ?? "Not assigned"}</dt>
                              <dd className="tabular text-foreground">{money(left.toFixed(2))}</dd>
                            </div>
                          )}
                        </dl>
                      </div>
                    );
                  })}
                  {splits.length > 0 && a.ledgers.some((l) => !ledgers.includes(l.accountId)) && (
                    <p className="text-muted-foreground">Other ledgers: {name(a.tags[k]) ?? "not assigned"}</p>
                  )}
                </div>
              );
            })}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Editor({ kind, kinds, onKind, assignment: a, money, onClose, save }: {
  kind: CostKind; kinds: CostKind[]; onKind: (k: CostKind) => void; assignment: CostAssignment; money: (v: string) => string; onClose: () => void;
  save: (whole: string | null, splits: { accountId: string; dimensionId: string; amount: string }[]) => Promise<{ ok: boolean; message: string } | null>;
}) {
  const [whole, setWhole] = React.useState(a.tags[kind] ?? "");
  const [rows, setRows] = React.useState<Row[]>(() => a.splits.filter((s) => s.kind === kind).map((s, key) => ({ key, accountId: s.accountId, dimensionId: s.dimensionId, amount: s.amount })));
  const nextKey = React.useRef(rows.length);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const list = a.dimensions.filter((d) => d.kind === kind);
  const word = kind.toLowerCase();
  /** What a split comes to: "25%" is a quarter of its ledger. */
  const amountOf = (r: Row) => {
    const typed = r.amount.trim();
    const m = PERCENT.exec(typed);
    return m ? dec(a.ledgers.find((l) => l.accountId === r.accountId)?.amount ?? 0).times(m[1]).div(100).toFixed(2) : typed;
  };
  const leftOf = (accountId: string) => {
    const total = dec(a.ledgers.find((l) => l.accountId === accountId)?.amount ?? 0);
    return total.minus(rows.filter((r) => r.accountId === accountId && AMOUNT.test(amountOf(r))).reduce((s, r) => s.plus(amountOf(r)), dec(0)));
  };
  const set = (key: number, patch: Partial<Row>) => setRows((l) => l.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  // The first ledger with something left to split, and a centre it isn't split to yet.
  const add = () => {
    const ledger = a.ledgers.find((l) => leftOf(l.accountId).gt(0)) ?? a.ledgers[0];
    const left = leftOf(ledger.accountId);
    const used = new Set(rows.filter((r) => r.accountId === ledger.accountId).map((r) => r.dimensionId));
    setRows((l) => [...l, { key: nextKey.current++, accountId: ledger.accountId, dimensionId: list.find((d) => !used.has(d.id))?.id ?? "", amount: left.gt(0) ? left.toFixed(2) : "" }]);
  };
  const over = a.ledgers.filter((l) => leftOf(l.accountId).lt(0));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (rows.some((r) => !AMOUNT.test(amountOf(r)) || !dec(amountOf(r)).gt(0) || !r.dimensionId)) return setError(`Give each split a ${word} and an amount above zero.`);
    setBusy(true);
    setError(null);
    const r = await save(whole || null, rows.map((x) => ({ accountId: x.accountId, dimensionId: x.dimensionId, amount: amountOf(x) })));
    setBusy(false);
    if (!r?.ok) return setError(r?.message ?? "Something went wrong. Try again.");
    toast.success(r.message);
    onClose();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {kinds.length > 1 && <SegmentedControl ariaLabel="What to assign" size="sm" value={kind} onChange={onKind} options={kinds.map((k) => ({ value: k, label: k }))} />}
      <FormField label={`${kind} for the whole voucher`} htmlFor="cc-whole" hint="Anything not split below counts towards it.">
        <NativeSelect id="cc-whole" value={whole} onChange={(e) => setWhole(e.target.value)}>
          <option value="">Not assigned</option>
          {list.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <div className="space-y-3">
        <p className="text-sm font-medium">Split between {word}s</p>
        {rows.map((r, i) => (
          <div key={r.key} className="grid gap-2 rounded-lg border bg-muted/30 p-3">
            <NativeSelect aria-label={`Ledger of split ${i + 1}`} value={r.accountId} onChange={(e) => set(r.key, { accountId: e.target.value })}>
              {a.ledgers.map((l) => (
                <option key={l.accountId} value={l.accountId}>
                  {l.name} · {money(l.amount)}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect aria-label={`${kind} of split ${i + 1}`} value={r.dimensionId} onChange={(e) => set(r.key, { dimensionId: e.target.value })}>
              <option value="">Choose a {word}…</option>
              {list.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </NativeSelect>
            <div className="flex gap-2">
              <Input aria-label={`Amount of split ${i + 1}`} inputMode="decimal" className="tabular" placeholder="Amount, or 25%" value={r.amount} onChange={(e) => set(r.key, { amount: e.target.value })} onBlur={() => PERCENT.test(r.amount.trim()) && set(r.key, { amount: amountOf(r) })} />
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove split ${i + 1}`} onClick={() => setRows((l) => l.filter((x) => x.key !== r.key))}>
                <Trash2 />
              </Button>
            </div>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={add} disabled={rows.length >= 200}>
          <Plus /> Add a split
        </Button>
        {rows.length > 0 && (
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {a.ledgers.filter((l) => rows.some((r) => r.accountId === l.accountId)).map((l) => {
              const left = leftOf(l.accountId);
              return (
                <li key={l.accountId} className={left.lt(0) ? "text-destructive" : undefined}>
                  {l.name}: {left.lt(0) ? `${money(left.abs().toFixed(2))} too much is split` : left.isZero() ? "all of it is split" : `${money(left.toFixed(2))} left for ${list.find((d) => d.id === whole)?.name ?? "“Not assigned”"}`}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {error && <Alert variant="danger">{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={busy} disabled={over.length > 0}>
          Save
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
