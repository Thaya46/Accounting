import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate } from "@/lib/dates";
import { supplierBanks } from "@/lib/accounting/supplier-payments";
import { PageHeader } from "@/components/ui/feedback";
import { SupplierTabs } from "../tabs";
import { SupplierList } from "./list";

export const metadata = { title: "Suppliers' bank accounts" };

export default async function SupplierBanks({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const suppliers = await supplierBanks(ctx);
  return (
    <>
      <PageHeader title="Suppliers' bank accounts" description="Where each supplier is paid. Every change is recorded in the audit log, and whoever approves a payment sees that the account changed." />
      <SupplierTabs workspaceId={ws} current="SUPPLIERS" canManage />
      <SupplierList
        workspaceId={ws}
        suppliers={suppliers.map((s) => ({
          id: s.id, name: s.name,
          bank: s.bank && { last4: s.bank.last4, ifsc: s.bank.ifsc, name: s.bank.bankName, holder: s.bank.holderName },
          readable: s.bank?.readable ?? true, changed: s.bank ? `${formatDate(isoDate(s.bank.changedAt))} by ${s.bank.changedByName}` : "",
        }))}
      />
    </>
  );
}
