import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft, Landmark } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { isMoneyAccount } from "@/lib/accounting/account-roles";
import { depositableEntries, listSections, sectionLabel } from "@/lib/accounting/tds";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Card } from "@/components/ui/card";
import { DepositForm } from "./deposit-form";

export const metadata = { title: "Deposit TDS or TCS" };

export default async function Deposit({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ kind?: string; section?: string }> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const kind = sp.kind === "TCS" ? "TCS" : "TDS";
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [entries, sections, accounts] = await Promise.all([
    depositableEntries(workspaceId, kind, today),
    listSections(workspaceId),
    prisma.account.findMany({ where: { workspaceId, isActive: true }, select: { id: true, name: true, type: true, subtype: true }, orderBy: { name: "asc" } }),
  ]);
  const used = sections.filter((s) => entries.some((e) => e.sectionId === s.id));
  const back = `/w/${workspaceId}/tds?kind=${kind}`;
  return (
    <>
      <Link href={back} className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> {kind === "TDS" ? "TDS deducted" : "TCS collected"}
      </Link>
      <PageHeader
        title={`Deposit ${kind}`}
        description={`Pay the government with challan ITNS 281, then record it here with the challan's BSR code and serial number. One challan covers one section.`}
      />
      {used.length ? (
        <DepositForm
          workspaceId={workspaceId}
          kind={kind}
          today={today}
          requestId={randomUUID()}
          currency={ctx.workspace.defaultCurrency}
          initialSection={used.some((s) => s.id === sp.section) ? sp.section! : used[0].id}
          sections={used.map((s) => ({ id: s.id, label: sectionLabel(s), paymentCode: s.paymentCode }))}
          entries={entries.map((e) => ({ id: e.id, date: e.date, sectionId: e.sectionId!, partyName: e.partyName, pan: e.pan, reference: e.reference, amount: e.amount, dueDate: e.dueDate!, overdue: e.state === "overdue" }))}
          accounts={accounts.filter(isMoneyAccount).map((a) => ({ id: a.id, name: a.name }))}
        />
      ) : (
        <Card>
          <EmptyState icon={Landmark} title={`No ${kind} waiting to be deposited`} description={`Everything ${kind === "TDS" ? "deducted" : "collected"} on posted documents has been deposited.`} />
        </Card>
      )}
    </>
  );
}
