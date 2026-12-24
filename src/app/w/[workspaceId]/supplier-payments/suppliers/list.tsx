"use client";

import * as React from "react";
import { Landmark, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { InlineAction } from "../../payroll/inline-action";
import { removeBankAction } from "../actions";
import { BankDialog, type BankSupplier } from "../bank-dialog";

export function SupplierList({ workspaceId, suppliers }: { workspaceId: string; suppliers: (BankSupplier & { readable: boolean; changed: string })[] }) {
  const [editing, setEditing] = React.useState<BankSupplier | null>(null);
  const [find, setFind] = React.useState("");
  const shown = suppliers.filter((s) => s.name.toLowerCase().includes(find.trim().toLowerCase()));
  if (!suppliers.length) return <Card><EmptyState icon={Landmark} title="No suppliers yet" description="Suppliers appear here once you add their ledgers or enter their bills." /></Card>;
  return (
    <>
      <Card>
        <div className="border-b p-4">
          <Input type="search" aria-label="Find a supplier" placeholder="Find a supplier" value={find} onChange={(e) => setFind(e.target.value)} className="max-w-xs" />
        </div>
        <ul className="divide-y text-sm">
          {shown.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <span className="min-w-0">
                <span className="font-medium">{s.name}</span>
                {s.bank ? (
                  <span className="block text-xs text-muted-foreground">
                    {s.bank.holder}, account ending {s.bank.last4}, {s.bank.ifsc}
                    {s.bank.name && `, ${s.bank.name}`}. Set on {s.changed}.
                  </span>
                ) : (
                  <span className="block text-xs text-muted-foreground">No bank details</span>
                )}
                {!s.readable && <span className="block text-xs text-expense">The account number can&apos;t be read any more. Enter it again.</span>}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setEditing(s)}>
                  {s.bank ? <Pencil /> : <Plus />} {s.bank ? "Change" : "Add"}
                </Button>
                {s.bank && <InlineAction action={removeBankAction.bind(null, workspaceId, s.id)}>Remove</InlineAction>}
              </span>
            </li>
          ))}
          {!shown.length && <li className="px-5 py-6 text-center text-muted-foreground">No supplier has that name.</li>}
        </ul>
      </Card>
      <BankDialog workspaceId={workspaceId} supplier={editing} onClose={() => setEditing(null)} />
    </>
  );
}
