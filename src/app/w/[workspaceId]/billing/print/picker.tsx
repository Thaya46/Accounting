"use client";

import * as React from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export type PrintRow = { id: string; number: string; date: string; party: string; amount: string };

/** Tick the documents, then open them all on one page to print or save as a PDF. */
export function PrintPicker({ workspaceId, rows, max, copies }: { workspaceId: string; rows: PrintRow[]; max: number; /** Invoices and notes come in copies; receipts and payments don't. */ copies: boolean }) {
  const [picked, setPicked] = React.useState<Set<string>>(() => new Set(rows.slice(0, max).map((r) => r.id)));
  const box = React.useRef<HTMLInputElement>(null);
  const all = rows.every((r) => picked.has(r.id));
  React.useEffect(() => {
    if (box.current) box.current.indeterminate = picked.size > 0 && !all;
  }, [picked, all]);
  const toggle = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const over = picked.size > max;
  return (
    <form action={`/print/${workspaceId}/invoices`} target="_blank">
      <Table>
        <THead>
          <TR>
            <TH className="w-10 pl-6">
              <input ref={box} type="checkbox" aria-label="Tick all" className="h-4 w-4 accent-primary align-middle" checked={all} onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))} />
            </TH>
            <TH>Number</TH>
            <TH>Date</TH>
            <TH>Party</TH>
            <TH className="pr-6 text-right">Amount</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.id}>
              <TD className="pl-6">
                <input id={`p-${r.id}`} type="checkbox" name="id" value={r.id} aria-label={`Print ${r.number}`} className="h-4 w-4 accent-primary align-middle" checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
              </TD>
              <TD className="whitespace-nowrap font-medium">
                <label htmlFor={`p-${r.id}`} className="cursor-pointer">
                  {r.number}
                </label>
              </TD>
              <TD className="whitespace-nowrap text-muted-foreground">{r.date}</TD>
              <TD>{r.party}</TD>
              <TD className="whitespace-nowrap pr-6 text-right tabular">{r.amount}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <div className="flex flex-wrap items-center gap-3 border-t px-6 py-4">
        {copies && (
          <NativeSelect name="copies" aria-label="Copies" defaultValue="one" className="w-auto">
            <option value="one">Original only</option>
            <option value="all">All copies GST asks for</option>
          </NativeSelect>
        )}
        <Button type="submit" disabled={!picked.size || over}>
          <Printer /> Open {picked.size} to print
        </Button>
        {over && (
          <Alert variant="warning" className="w-full">
            Up to {max} can be printed at a time. Untick some, or choose fewer days.
          </Alert>
        )}
      </div>
    </form>
  );
}
