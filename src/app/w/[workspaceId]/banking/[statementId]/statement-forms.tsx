"use client";

import * as React from "react";
import { RefreshCw, Trash2 } from "lucide-react";
import type { StatementLineView } from "@/lib/accounting/bank-statements";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton, useActionResult } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import { billsAction, candidatesAction, deleteStatementAction, lineAction, reconcileAction, rematchAction } from "../actions";

type Ledger = { id: string; name: string; group: string; party: boolean };
type Candidate = Awaited<ReturnType<typeof candidatesAction>>[number];
type Bill = Awaited<ReturnType<typeof billsAction>>[number];

function InlineError() {
  const { result, pending } = useActionResult();
  if (pending || !result || result.ok) return null;
  return <p className="mt-1 max-w-56 text-left text-xs text-expense">{result.message}</p>;
}

function QuickButton({ action, op, label }: { action: (prev: null | { ok: boolean; message: string }, data: FormData) => Promise<{ ok: boolean; message: string } | null>; op: string; label: string }) {
  return (
    <ActionForm customMessage action={action} className="inline-block">
      <input type="hidden" name="op" value={op} />
      <SubmitButton variant="ghost" size="sm">
        {label}
      </SubmitButton>
      <InlineError />
    </ActionForm>
  );
}

export function LineActions({ workspaceId: ws, statementId, line: l, ledgers, canCreate, currency }: { workspaceId: string; statementId: string; line: StatementLineView; ledgers: Ledger[]; canCreate: boolean; currency: string }) {
  const action = lineAction.bind(null, ws, statementId, l.id);
  if (l.reconciled) return null;
  if (l.status === "IGNORED") return <QuickButton action={action} op="UNIGNORE" label="Undo" />;
  if (l.status !== "UNMATCHED") return <QuickButton action={action} op="UNMATCH" label="Unmatch" />;
  const amount = formatMoney(l.amount.replace("-", ""), currency, { decimals: true });
  return (
    <div className="flex flex-wrap items-start justify-end gap-1">
      {canCreate && <MakeEntry ws={ws} action={action} line={l} ledgers={ledgers} amount={amount} />}
      <MatchByHand ws={ws} action={action} line={l} amount={amount} />
      <QuickButton action={action} op="IGNORE" label="Ignore" />
    </div>
  );
}

function MakeEntry({ ws, action, line: l, ledgers, amount }: { ws: string; action: Parameters<typeof QuickButton>[0]["action"]; line: StatementLineView; ledgers: Ledger[]; amount: string }) {
  const [open, setOpen] = React.useState(false);
  const [ledger, setLedger] = React.useState("");
  const [bills, setBills] = React.useState<Bill[]>([]);
  const chosen = ledgers.find((x) => x.id === ledger);
  const moneyIn = !l.amount.startsWith("-");
  React.useEffect(() => {
    let live = true;
    setBills([]);
    if (chosen?.party) billsAction(ws, ledger, l.date).then((b) => live && setBills(b));
    return () => {
      live = false;
    };
  }, [ws, ledger, chosen?.party, l.date]);
  const groups = [...new Set(ledgers.map((x) => x.group))];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">Make entry</Button>
      </DialogTrigger>
      <DialogContent title={`${moneyIn ? "Money in" : "Money out"}: ${amount} on ${formatDate(l.date)}`} description={l.description}>
        <ActionForm customMessage action={action} className="space-y-4">
          <input type="hidden" name="op" value="CREATE" />
          <FormField label={moneyIn ? "Received from or for" : "Paid to or for"} htmlFor={`m-l-${l.id}`} required>
            <NativeSelect id={`m-l-${l.id}`} name="ledgerId" required value={ledger} onChange={(e) => setLedger(e.target.value)}>
              <option value="">Choose a ledger…</option>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {ledgers
                    .filter((x) => x.group === g)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </NativeSelect>
          </FormField>
          {chosen?.party && (
            <FormField label="Against bill" htmlFor={`m-b-${l.id}`} hint={bills.length ? undefined : "No open invoices or bills on this date."}>
              <NativeSelect id={`m-b-${l.id}`} name="billRef" defaultValue="">
                <option value="">None (advance or on account)</option>
                {bills.map((b) => (
                  <option key={b.refNo} value={b.refNo}>
                    {b.label}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
          <FormField label="Narration" htmlFor={`m-n-${l.id}`} hint="Left empty, the bank's narration.">
            <Input id={`m-n-${l.id}`} name="narration" maxLength={300} />
          </FormField>
          <ActionMessage />
          <DoneFooter close={() => setOpen(false)} label={moneyIn ? "Record the receipt" : "Record the payment"} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function MatchByHand({ ws, action, line: l, amount }: { ws: string; action: Parameters<typeof QuickButton>[0]["action"]; line: StatementLineView; amount: string }) {
  const [open, setOpen] = React.useState(false);
  const [list, setList] = React.useState<Candidate[] | null>(null);
  React.useEffect(() => {
    if (!open) return;
    let live = true;
    setList(null);
    candidatesAction(ws, l.id).then((c) => live && setList(c));
    return () => {
      live = false;
    };
  }, [open, ws, l.id]);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          Match
        </Button>
      </DialogTrigger>
      <DialogContent title={`Match ${amount} on ${formatDate(l.date)}`} description={l.description}>
        <ActionForm customMessage action={action} className="space-y-4">
          <input type="hidden" name="op" value="MATCH" />
          {list === null ? (
            <p className="text-sm text-muted-foreground">Looking for entries…</p>
          ) : list.length ? (
            <fieldset className="max-h-80 space-y-2 overflow-y-auto">
              <legend className="mb-2 text-sm text-muted-foreground">Unreconciled entries of the same amount within two months:</legend>
              {list.map((c, i) => (
                <label key={c.id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                  <input type="radio" name="journalLineId" value={c.id} defaultChecked={i === 0} className="mt-0.5 accent-[var(--primary)]" />
                  <span>
                    <span className="font-medium">
                      {c.entry ? `Entry ${c.entry}` : `Journal ${c.journal}`} · {formatDate(c.date)}
                    </span>
                    <span className="block text-muted-foreground">{c.description}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="text-sm text-muted-foreground">No unreconciled entry of this amount within two months. Make an entry for it instead.</p>
          )}
          <ActionMessage />
          <DoneFooter close={() => setOpen(false)} label="Match" hide={!list?.length} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function DoneFooter({ close, label, hide = false }: { close: () => void; label: string; hide?: boolean }) {
  const { result } = useActionResult();
  return (
    <DialogFooter>
      {result?.ok ? (
        <Button type="button" onClick={close}>
          Done
        </Button>
      ) : (
        <>
          <Button type="button" variant="ghost" onClick={close}>
            Close
          </Button>
          {!hide && <SubmitButton>{label}</SubmitButton>}
        </>
      )}
    </DialogFooter>
  );
}

export function RematchButton({ workspaceId, statementId }: { workspaceId: string; statementId: string }) {
  return (
    <ActionForm customMessage action={rematchAction.bind(null, workspaceId, statementId)} className="flex flex-col items-end gap-2">
      <SubmitButton size="sm" variant="outline">
        <RefreshCw /> Match again
      </SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}

export function DeleteStatement({ workspaceId, statementId }: { workspaceId: string; statementId: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <Trash2 /> Delete
        </Button>
      </DialogTrigger>
      <DialogContent title="Delete this statement?" description="Its lines and their matches are removed. Entries you made from it stay in the books. You can upload the file again afterwards.">
        <ActionForm customMessage action={deleteStatementAction.bind(null, workspaceId, statementId)} className="space-y-4">
          <ActionMessage />
          <DialogFooter>
            <SubmitButton variant="destructive">Delete the statement</SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function ReconcileForm({ workspaceId, statementId, closing, disabled }: { workspaceId: string; statementId: string; closing: string; disabled: boolean }) {
  return (
    <ActionForm customMessage action={reconcileAction.bind(null, workspaceId, statementId)} className="space-y-3">
      <FormField label="Closing balance on the statement" htmlFor="r-balance" required hint={closing ? "From the last row of the statement." : "The statement has no balance column: type it in."}>
        <Input id="r-balance" name="balance" required inputMode="decimal" className="tabular" defaultValue={closing} disabled={disabled} />
      </FormField>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="accept" className="mt-0.5 size-4 accent-[var(--primary)]" disabled={disabled} />
        <span>Record any difference and reconcile anyway</span>
      </label>
      <SubmitButton disabled={disabled}>Reconcile matched lines</SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}
