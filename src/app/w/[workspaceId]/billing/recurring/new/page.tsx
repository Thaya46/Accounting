import Link from "next/link";
import { ArrowLeft, Repeat } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { repeatable } from "@/lib/accounting/recurring";
import { recurringDate } from "@/lib/accounting/recurring-dates";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { RecurringForm } from "../recurring-form";

export const metadata = { title: "New recurring invoice" };

export default async function NewRecurring({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string }> }) {
  const { workspaceId } = await params;
  const { from } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const source = from ? await repeatable(ctx, from) : { problem: "Pick the sales invoice to repeat." };
  const back = (
    <Link href={`/w/${workspaceId}/billing/recurring`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" /> Recurring invoices
    </Link>
  );
  if ("problem" in source || !from)
    return (
      <>
        {back}
        <PageHeader title="New recurring invoice" />
        <Card>
          <EmptyState
            icon={Repeat} title={from ? "This invoice can't be repeated" : "Choose an invoice"} description={"problem" in source ? source.problem : undefined}
            action={
              <Button asChild variant="outline">
                <Link href={`/w/${workspaceId}/billing/recurring`}>Choose an invoice</Link>
              </Button>
            }
          />
        </Card>
      </>
    );
  const v = source.values;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const party = await prisma.account.findFirstOrThrow({ where: { id: v.party, workspaceId }, select: { name: true, email: true, creditLimit: true } });
  // The first month on from the invoice that hasn't passed.
  let n = 1;
  while (n < 240 && recurringDate(v.date, "MONTHLY", n) < today) n++;
  return (
    <>
      {back}
      <PageHeader title="New recurring invoice" description={`Repeats ${v.ref} to ${party.name}.`} />
      <div className="max-w-3xl">
        <RecurringForm
          workspaceId={workspaceId} currency={source.currency} taxed={v.gst !== "none" && !v.lut} party={{ name: party.name, email: party.email, limited: party.creditLimit !== null }}
          mode={{ from, firstDate: recurringDate(v.date, "MONTHLY", n), today }}
          values={{
            name: party.name.slice(0, 120), dueDays: Math.max(0, Math.min(365, Math.round((Date.parse(v.due) - Date.parse(v.date)) / 86_400_000))), occurrences: null, endDate: null, autoCreate: false, emailEach: false, overLimit: false,
            items: v.lines.map((l) => ({ name: l.name, qty: l.qty, price: l.price, discount: Number(l.discount) ? l.discount : "", unit: l.unit, gstRate: l.gstRate })),
          }}
        />
      </div>
    </>
  );
}
