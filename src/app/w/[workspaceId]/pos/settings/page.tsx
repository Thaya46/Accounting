import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { isMoneyAccount } from "@/lib/accounting/account-roles";
import { registrations as listRegistrations } from "@/lib/accounting/gst-register";
import { NEW_WALK_IN } from "@/lib/accounting/pos";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { savePosSettingsAction } from "../actions";

export const metadata = { title: "Counter settings" };

type Option = { id: string; name: string };
function Select({ id, name, options, value, none, required }: { id: string; name: string; options: Option[]; value: string | null | undefined; none?: string; required?: boolean }) {
  return (
    <NativeSelect id={id} name={name} defaultValue={value ?? ""} required={required}>
      {none !== undefined && <option value="">{none}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </NativeSelect>
  );
}

export default async function PosSettings({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  await requireWorkspace(workspaceId, "SETTINGS_MANAGE");
  const [settings, accounts, regs, godowns, levels] = await Promise.all([
    prisma.posSettings.findUnique({ where: { workspaceId } }),
    prisma.account.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" }, include: { group: { select: { name: true } } } }),
    listRegistrations(workspaceId),
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" } }),
    prisma.priceLevel.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } }),
  ]);
  const customers = accounts.filter((a) => a.type === "ASSET" && (a.partyType === "DEBTOR" || a.subtype === "RECEIVABLE"));
  const income = accounts.filter((a) => a.type === "INCOME");
  const taxes = accounts.filter((a) => a.type === "LIABILITY" && (a.subtype === "TAX" || a.group?.name === "Duties & Taxes"));
  const money = accounts.filter((a) => isMoneyAccount(a) && a.type === "ASSET");
  const cash = money.filter((a) => a.subtype === "CASH");
  const banks = money.filter((a) => a.subtype !== "CASH");

  // First time: suggest the obvious ledgers.
  const walkIn = customers.find((c) => /walk.?in|cash (customer|sales)/i.test(c.name));
  const s = settings ?? {
    partyId: walkIn?.id ?? NEW_WALK_IN,
    incomeAccountId: (income.find((a) => a.group?.name === "Sales Accounts" || a.code.includes("SALES")) ?? income[0])?.id ?? null,
    taxAccountId: (taxes.find((a) => /output/i.test(a.name)) ?? taxes[0])?.id ?? null,
    registrationId: regs.length === 1 ? regs[0].id : null,
    godownId: godowns[0]?.id ?? null,
    priceLevelId: null,
    cashAccountId: cash[0]?.id ?? null,
    cardAccountId: banks[0]?.id ?? null,
    upiAccountId: banks[0]?.id ?? null,
    roundOff: true,
    prefix: "POS",
    receiptFooter: "Thank you. Visit again!",
  };

  return (
    <>
      <Link href={`/w/${workspaceId}/pos`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Point of sale
      </Link>
      <PageHeader title="Counter settings" description="Who counter bills are made out to, which ledgers they post to, and how they're priced and paid." />
      <ActionForm action={savePosSettingsAction.bind(null, workspaceId)} className="grid items-start gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Bills</CardTitle>
            <CardDescription>Each counter bill is a sales invoice, numbered in its own series.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <FormField label="Bill walk-in sales to" htmlFor="p-party" required hint="The cashier can still pick a named customer for a bill.">
              <NativeSelect id="p-party" name="partyId" defaultValue={s.partyId ?? ""} required>
                {!walkIn && <option value={NEW_WALK_IN}>Make a &quot;Walk-in Customers&quot; ledger</option>}
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Sales ledger" htmlFor="p-income" required>
              <Select id="p-income" name="incomeAccountId" options={income} value={s.incomeAccountId} none="Choose…" required />
            </FormField>
            <FormField label="GST registration" htmlFor="p-reg" hint="Bills charge GST under it. None: no GST is charged.">
              <NativeSelect id="p-reg" name="registrationId" defaultValue={s.registrationId ?? ""}>
                <option value="">None</option>
                {regs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.gstin} · {r.legalName}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Output GST ledger" htmlFor="p-tax">
              <Select id="p-tax" name="taxAccountId" options={taxes.length ? taxes : accounts.filter((a) => a.type === "LIABILITY")} value={s.taxAccountId} none="None" />
            </FormField>
            <FormField label="Bill number prefix" htmlFor="p-prefix" required hint="Bills are numbered like POS/26-27/0001.">
              <Input id="p-prefix" name="prefix" required maxLength={5} pattern="[A-Za-z][A-Za-z0-9-]{0,4}" defaultValue={s.prefix} className="font-mono uppercase" />
            </FormField>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="roundOff" defaultChecked={s.roundOff} className="h-4 w-4 accent-[var(--primary)]" /> Round each bill to the nearest rupee
            </label>
            <FormField label="Receipt footer" htmlFor="p-footer">
              <Input id="p-footer" name="receiptFooter" maxLength={200} defaultValue={s.receiptFooter ?? ""} />
            </FormField>
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Payments</CardTitle>
              <CardDescription>Where each way of paying goes. Leave one blank to not take it.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <FormField label="Cash into" htmlFor="p-cash">
                <Select id="p-cash" name="cashAccountId" options={money} value={s.cashAccountId} none="Not taken" />
              </FormField>
              <FormField label="Card payments into" htmlFor="p-card">
                <Select id="p-card" name="cardAccountId" options={money} value={s.cardAccountId} none="Not taken" />
              </FormField>
              <FormField label="UPI payments into" htmlFor="p-upi">
                <Select id="p-upi" name="upiAccountId" options={money} value={s.upiAccountId} none="Not taken" />
              </FormField>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Stock and prices</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <FormField label="Sell from godown" htmlFor="p-godown">
                <Select id="p-godown" name="godownId" options={godowns} value={s.godownId} none="Main godown" />
              </FormField>
              <FormField label="Price list" htmlFor="p-level" hint="None: each item's own selling price. A customer on a price level gets theirs.">
                <Select id="p-level" name="priceLevelId" options={levels} value={s.priceLevelId} none="Standard selling prices" />
              </FormField>
              <SubmitButton>Save settings</SubmitButton>
            </CardContent>
          </Card>
        </div>
      </ActionForm>
    </>
  );
}
