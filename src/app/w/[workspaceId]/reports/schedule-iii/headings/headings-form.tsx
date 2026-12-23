"use client";

import * as React from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";
import { HEADS, type Head } from "@/lib/accounting/schedule-iii";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { saveHeadingsAction } from "./actions";

export type HeadingRow = { id: string; code: string; name: string; usual: Head; /** The heading chosen for it, or "" for the usual one. */ chosen: Head | "" };
export type HeadingSection = { title: string; options: Head[]; rows: HeadingRow[] };

export function HeadingsForm({ workspaceId, sections, shareCount }: { workspaceId: string; sections: HeadingSection[]; shareCount: string }) {
  const [picks, setPicks] = React.useState<Record<string, string>>({});
  const [shares, setShares] = React.useState(shareCount);
  const [search, setSearch] = React.useState("");
  const [result, setResult] = React.useState<ActionResult>(null);
  const [pending, start] = React.useTransition();
  const rows = sections.flatMap((s) => s.rows);
  const changed = rows.filter((r) => picks[r.id] !== undefined && picks[r.id] !== r.chosen);
  const dirty = changed.length > 0 || shares.trim() !== shareCount;
  const words = search.trim().toLowerCase();
  const visible = sections.map((s) => ({ ...s, rows: words ? s.rows.filter((r) => `${r.code} ${r.name} ${HEADS[r.chosen || r.usual]}`.toLowerCase().includes(words)) : s.rows })).filter((s) => s.rows.length);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        start(async () => {
          const answer = await saveHeadingsAction(workspaceId, Object.fromEntries(changed.map((r) => [r.id, picks[r.id]])), shares.trim());
          if (answer?.ok) {
            // A toast, because the form starts afresh when the number of shares changes.
            toast.success(answer.message);
            setPicks({});
            setResult(null);
          } else setResult(answer ?? { ok: false, message: "Something went wrong. Try again." });
        });
      }}
      aria-busy={pending}
      className="space-y-4"
    >
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <div>
          <Label htmlFor="shares">Number of equity shares</Label>
          <Input id="shares" inputMode="numeric" value={shares} onChange={(e) => setShares(e.target.value.replace(/[,\s]/g, ""))} placeholder="For example 10000" className="mt-1.5" />
          <p className="mt-1 text-xs text-muted-foreground">Used for the earnings per share. Leave it empty to show none.</p>
        </div>
        <div>
          <Label htmlFor="find">Find a ledger</Label>
          <Input id="find" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, code or heading" className="mt-1.5" />
        </div>
      </Card>
      {visible.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No ledger matches that.</p>}
      {visible.map((s) => (
        <Card key={s.title} className="overflow-hidden">
          <CardHeader>
            <CardTitle className="text-base">{s.title}</CardTitle>
            <CardDescription>
              {s.rows.length} {s.rows.length === 1 ? "ledger" : "ledgers"}
            </CardDescription>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Ledger</TH>
                <TH className="w-[55%] pr-6">Heading</TH>
              </TR>
            </THead>
            <TBody>
              {s.rows.map((r) => {
                const value = picks[r.id] ?? r.chosen;
                return (
                  <TR key={r.id}>
                    <TD className="pl-6">
                      <span className="mr-2 font-mono text-xs text-muted-foreground">{r.code}</span>
                      {r.name}
                    </TD>
                    <TD className="pr-6">
                      <NativeSelect aria-label={`Heading for ${r.name}`} value={value} onChange={(e) => setPicks((p) => ({ ...p, [r.id]: e.target.value }))} className={cn("min-w-44", value !== "" && "font-medium")}>
                        <option value="">Usual: {HEADS[r.usual]}</option>
                        {s.options.map((h) => (
                          <option key={h} value={h}>
                            {HEADS[h]}
                          </option>
                        ))}
                      </NativeSelect>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </Card>
      ))}
      {result && !pending && <Alert variant="danger">{result.message}</Alert>}
      <div className="sticky bottom-0 z-10 flex items-center gap-3 border-t bg-background/95 py-3 backdrop-blur">
        <Button type="submit" loading={pending} disabled={!dirty}>
          Save headings
        </Button>
        <span className="text-sm text-muted-foreground">{changed.length ? `${changed.length} changed` : dirty ? "Number of shares changed" : "Nothing to save"}</span>
      </div>
    </form>
  );
}
