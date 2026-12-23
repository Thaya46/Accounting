import Link from "next/link";
import { Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { DEFAULT_PT } from "@/lib/accounting/payroll-rules";
import { listComponents, payrollSettings } from "@/lib/accounting/payroll";
import { states } from "@/lib/accounting/gst-india";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayrollTabs } from "../tabs";
import { BenefitForm } from "./benefit-form";
import { ComponentForm } from "./component-form";
import { SettingsForm } from "./settings-form";

export const metadata = { title: "Payroll settings" };

export default async function PayrollSettings({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string }> }) {
  const { workspaceId: ws } = await params;
  const { edit } = await searchParams;
  await requireWorkspace(ws, "PAYROLL_MANAGE");
  const [settings, components, ledgers] = await Promise.all([
    payrollSettings(prisma, ws),
    listComponents(ws),
    prisma.account.findMany({ where: { workspaceId: ws, isActive: true, type: { in: ["EXPENSE", "LIABILITY", "ASSET", "INCOME"] }, NOT: { subtype: { in: ["BANK", "CASH", "WALLET", "RECEIVABLE", "PAYABLE", "INVENTORY"] } } }, orderBy: [{ type: "asc" }, { name: "asc" }], select: { id: true, name: true, type: true } }),
  ]);
  const editing = edit === "new" ? null : components.find((c) => c.id === edit);
  const stateList = Object.entries(states).filter(([code]) => /^\d{2}$/.test(code) && Number(code) <= 38).sort((a, b) => a[1].localeCompare(b[1]));
  const defaults = Object.fromEntries(Object.entries(DEFAULT_PT).map(([k, v]) => [k, { table: v.table, note: v.note }]));

  return (
    <>
      <PageHeader title="Payroll" description="PF, ESI and professional tax, bonus and gratuity limits, bank file layouts, and what is on the payslip." />
      <PayrollTabs workspaceId={ws} current="SETTINGS" />
      <SettingsForm workspaceId={ws} values={settings} states={stateList} defaults={defaults} />
      <BenefitForm workspaceId={ws} values={settings} />
      <Card className="mb-6">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Bank payment files</CardTitle>
            <CardDescription>The columns your bank wants in the file for paying salaries. ICICI and a general list are built in; copy others from your bank&apos;s sample.</CardDescription>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href={`/w/${ws}/payroll/settings/bank-files`}>File layouts</Link>
          </Button>
        </CardHeader>
      </Card>
      {(edit === "new" || editing) && <ComponentForm key={editing?.id ?? "new"} workspaceId={ws} value={editing ?? null} ledgers={ledgers} />}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Pay components</CardTitle>
            <CardDescription>The earnings and deductions on the payslip. PF, ESI, professional tax and TDS are worked out on their own.</CardDescription>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href={`/w/${ws}/payroll/settings?edit=new`}>
              <Plus /> Add
            </Link>
          </Button>
        </CardHeader>
        <Table>
          <THead>
            <TR>
              <TH className="pl-6">Component</TH>
              <TH>Kind</TH>
              <TH className="pr-6">Ledger</TH>
            </TR>
          </THead>
          <TBody>
            {components.map((c) => (
              <TR key={c.id} className={c.isActive ? undefined : "opacity-60"}>
                <TD className="pl-6">
                  <Link href={`/w/${ws}/payroll/settings?edit=${c.id}`} className="font-medium text-primary hover:underline">
                    {c.name}
                  </Link>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {c.isWage && <Badge variant="info">Wages for PF</Badge>}
                    {c.taxHead === "HRA" && <Badge variant="muted">HRA</Badge>}
                    {c.variable && <Badge variant="muted">Entered monthly</Badge>}
                    {!c.prorate && <Badge variant="muted">Not for days worked</Badge>}
                    {!c.isActive && <Badge variant="muted">Not in use</Badge>}
                  </span>
                </TD>
                <TD>{c.kind === "DEDUCTION" ? "Deduction" : "Earning"}</TD>
                <TD className="pr-6 text-sm text-muted-foreground">{c.ledger?.name ?? (c.kind === "DEDUCTION" ? "Salary Advances" : "Salaries & Wages")}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Card>
    </>
  );
}
