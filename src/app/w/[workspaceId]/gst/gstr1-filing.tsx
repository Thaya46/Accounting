import { randomUUID } from "node:crypto";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { formatDate } from "@/lib/dates";
import type { Gstr1Amendments } from "@/lib/accounting/gstr1-amend";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { cancelGstr1FilingAction, markGstr1FiledAction } from "./actions";

type FilingState = {
  filed: { id: string; filedOn: string; arn: string | null; by: string } | null;
  latest: { id: string; period: string } | null;
  next: string | null;
};

const monthName = (m: string) => new Date(m + "-01T00:00:00Z").toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** Under the GSTR-1 tables: whether it's filed, the button to mark it, and what the amendments need by hand. */
export function Gstr1Filing({ ws, registration, month, today, filing, amend, canManage }: {
  ws: string; registration: string; month: string; today: string; filing: FilingState; amend?: Gstr1Amendments; canManage: boolean;
}) {
  const over = today >= new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 10);
  const inOrder = !filing.next || filing.next === month;
  return (
    <div className="space-y-3 border-t px-6 py-4 text-sm">
      {amend && (amend.late.length > 0 || amend.attention.length > 0 || amend.replaced.length > 0) && (
        <div className="space-y-2">
          {amend.late.length > 0 && (
            <p className="text-muted-foreground">
              Reported here for the first time, with their own dates: {amend.late.map((l) => `${l.number} (${monthName(l.month)})`).join(", ")}.
            </p>
          )}
          {amend.replaced.length > 0 && (
            <p className="text-muted-foreground">
              Cancelled and issued again, reported as amendments with the new number: {amend.replaced.map((r) => `${r.number} → ${r.by} (${monthName(r.month)})`).join(", ")}.
            </p>
          )}
          {amend.attention.length > 0 && (
            <Alert variant="warning">
              <p className="font-medium">To deal with by hand</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {amend.attention.map((a) => (
                  <li key={a.month + a.number}>
                    {a.number} ({monthName(a.month)}) {a.message}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
        </div>
      )}
      {filing.filed ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-success" aria-hidden />
            Filed on {formatDate(filing.filed.filedOn)}
            {filing.filed.arn ? `, ARN ${filing.filed.arn}` : ""} (marked by {filing.filed.by}). Changes to its invoices now are reported as amendments in{" "}
            {filing.next === month ? "the next GSTR-1" : monthName(filing.next ?? month)}.
          </p>
          {canManage && filing.latest?.id === filing.filed.id && (
            <ActionForm action={cancelGstr1FilingAction.bind(null, ws, filing.filed.id)} className="flex items-end gap-2">
              <Input name="reason" placeholder="Reason for cancelling" required maxLength={200} className="h-8 w-56" aria-label="Reason for cancelling" />
              <SubmitButton size="sm" variant="outline">Cancel filing</SubmitButton>
            </ActionForm>
          )}
        </div>
      ) : canManage && over && inOrder ? (
        <ActionForm action={markGstr1FiledAction.bind(null, ws, registration, month)} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="requestId" value={randomUUID()} />
          <FormField label="Filed on" htmlFor="g1-filed">
            <Input id="g1-filed" name="filedOn" type="date" required defaultValue={today} max={today} className="w-40" />
          </FormField>
          <FormField label="ARN (optional)" htmlFor="g1-arn">
            <Input id="g1-arn" name="arn" maxLength={15} className="w-48 font-mono uppercase" />
          </FormField>
          <SubmitButton size="sm">Mark GSTR-1 as filed</SubmitButton>
          <p className="basis-full text-xs text-muted-foreground">
            Once you've filed it on the portal. BIZACC keeps what it reported: invoices of this month changed later are reported as amendments in the next GSTR-1 (until 30 November after the
            financial year), and GSTR-3B takes this month&apos;s output tax from it.
          </p>
        </ActionForm>
      ) : !filing.filed && filing.next && filing.next !== month && month > filing.next ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <AlertTriangle className="size-4 text-warning" aria-hidden /> Mark {monthName(filing.next)} as filed first: GSTR-1s are marked in order.
        </p>
      ) : null}
    </div>
  );
}
