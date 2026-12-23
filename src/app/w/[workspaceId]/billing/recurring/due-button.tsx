"use client";

import * as React from "react";
import Link from "next/link";
import { FilePlus2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import type { RecurringResult } from "@/lib/accounting/recurring";
import { createDueAction } from "./actions";

/** Makes the recurring invoices that are due, and says which were made and what stopped the others. */
export function CreateDue({ workspaceId, only, due }: { workspaceId: string; only?: string; due: number }) {
  const [busy, start] = React.useTransition();
  const [result, setResult] = React.useState<{ error: string } | RecurringResult | null>(null);
  const run = () =>
    start(async () => {
      setResult(null);
      setResult(await createDueAction(workspaceId, only));
    });
  if (!due && !result) return null;
  return (
    <div className="space-y-3">
      {due > 0 && (
        <Alert variant="info" title={`${due} ${due === 1 ? "invoice is" : "invoices are"} due`}>
          <p>Each one is dated the day it fell due and takes the next invoice number.</p>
          <Button type="button" size="sm" className="mt-3" loading={busy} onClick={run}>
            <FilePlus2 /> {due === 1 ? "Create it now" : `Create ${due} invoices`}
          </Button>
        </Alert>
      )}
      {result && !busy && ("error" in result ? (
        <Alert variant="danger">{result.error}</Alert>
      ) : (
        <>
          {result.made.length > 0 && (
            <Alert variant="success" title={`${result.made.length} ${result.made.length === 1 ? "invoice" : "invoices"} made`}>
              <ul className="space-y-0.5">
                {result.made.map((m) => (
                  <li key={m.id}>
                    <Link href={`/w/${workspaceId}/transactions/${m.id}`} className="font-medium underline">
                      {m.number}
                    </Link>{" "}
                    · {m.name}
                    {m.note ? ` · ${m.note}` : ""}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          {result.problems.length > 0 && (
            <Alert variant="danger" title="Not made">
              <ul className="space-y-0.5">
                {result.problems.map((p) => (
                  <li key={p.name + p.message}>
                    {p.name}: {p.message}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          {result.more && <Alert variant="warning">There are more to make. Press the button again to carry on.</Alert>}
          {!result.made.length && !result.problems.length && !result.more && <Alert variant="info">Nothing is due any more.</Alert>}
        </>
      ))}
    </div>
  );
}
