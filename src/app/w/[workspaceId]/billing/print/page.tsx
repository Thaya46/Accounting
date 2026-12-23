import Link from "next/link";
import { ArrowLeft, Printer } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { isPrintKind, MAX_PRINT, printable, PRINT_KINDS, type PrintKind } from "@/lib/accounting/print-many";
import { formatDate, isoDate, parseISODate, startOfMonth, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { PrintPicker } from "./picker";

export const metadata = { title: "Print several" };

function readDay(v: string | undefined, fallback: string) {
  try {
    return v ? parseISODate(v) : parseISODate(fallback);
  } catch {
    return parseISODate(fallback);
  }
}

export default async function PrintSeveral({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ kind?: string; from?: string; to?: string; party?: string }> }) {
  const { workspaceId } = await params;
  const input = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const kind: PrintKind = isPrintKind(input.kind) ? input.kind : "SALES";
  const from = readDay(input.from, startOfMonth(today));
  const to = readDay(input.to, today);
  const customers = kind === "SALES" || kind === "CREDIT_NOTE" || kind === "RECEIPT";
  const [parties, found] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, isActive: true, OR: customers ? [{ partyType: "DEBTOR" }, { subtype: "RECEIVABLE" }] : [{ partyType: "CREDITOR" }, { subtype: "PAYABLE" }] }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 2000 }),
    printable(workspaceId, { kind, from, to, party: input.party || undefined }),
  ]);
  const rows = found.rows.map((r) => ({ id: r.id, number: r.invoiceNumber ?? r.reference ?? `#${r.number}`, date: formatDate(r.date), party: r.partyName ?? r.partyLedger?.name ?? "", amount: formatMoney(r.amount, r.currency, { decimals: true }) }));
  return (
    <>
      <Link href={`/w/${workspaceId}/billing`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Invoices and bills
      </Link>
      <PageHeader title="Print several" description="Choose the documents, then print them together or save them as one PDF. Each starts on a new page." />
      <Card className="overflow-hidden">
        <CardHeader>
          <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.5fr_auto] lg:items-end">
            <FormField label="Documents" htmlFor="p-kind">
              <NativeSelect id="p-kind" name="kind" defaultValue={kind}>
                {Object.entries(PRINT_KINDS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="From" htmlFor="p-from">
              <Input id="p-from" name="from" type="date" defaultValue={isoDate(from)} />
            </FormField>
            <FormField label="Through" htmlFor="p-to">
              <Input id="p-to" name="to" type="date" defaultValue={isoDate(to)} />
            </FormField>
            <FormField label={customers ? "Customer" : "Supplier"} htmlFor="p-party">
              <NativeSelect id="p-party" name="party" defaultValue={input.party ?? ""} key={customers ? "customer" : "supplier"}>
                <option value="">Everyone</option>
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <Button variant="outline">Show</Button>
          </form>
          {found.count > rows.length && <Alert variant="info" className="mt-3">Showing the first {rows.length} of {found.count}. Choose fewer days to see the rest.</Alert>}
        </CardHeader>
        {rows.length ? (
          <PrintPicker key={`${kind}|${isoDate(from)}|${isoDate(to)}|${input.party ?? ""}`} workspaceId={workspaceId} rows={rows} max={MAX_PRINT} copies={kind !== "RECEIPT" && kind !== "PAYMENT"} />
        ) : (
          <EmptyState icon={Printer} title={`No ${PRINT_KINDS[kind].toLowerCase()} in this period`} description="Choose other dates, or another kind of document. Only posted ones are listed." />
        )}
      </Card>
    </>
  );
}
