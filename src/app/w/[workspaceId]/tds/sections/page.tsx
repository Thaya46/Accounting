import Link from "next/link";
import { Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatMoney } from "@/lib/money";
import { listSections, sectionView } from "@/lib/accounting/tds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TdsTabs } from "../tabs";
import { SectionForm } from "./section-form";

export const metadata = { title: "TDS and TCS sections" };

export default async function Sections({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string }> }) {
  const { workspaceId } = await params;
  const { edit } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const canEdit = ctx.permissions.has("ACCOUNTS_MANAGE");
  const sections = (await listSections(workspaceId)).map(sectionView);
  const editing = canEdit && edit ? (edit === "new" ? "new" : sections.find((s) => s.id === edit)) : null;
  const money = (v: string | null) => (v ? formatMoney(v, "INR") : "—");
  const rates = (s: (typeof sections)[number]) => (s.rateIndividual === s.rateOther ? `${s.rateOther}%` : `${s.rateIndividual}% / ${s.rateOther}%`);

  return (
    <>
      <PageHeader
        title="TDS and TCS"
        description="The rates and limits used when you pick a section on a bill or invoice. They start at the tax year 2026-27 figures; change them if the law or your situation changes."
        actions={
          canEdit ? (
            <Button asChild size="sm">
              <Link href={`/w/${workspaceId}/tds/sections?edit=new`}>
                <Plus /> Add a section
              </Link>
            </Button>
          ) : undefined
        }
      />
      <TdsTabs workspaceId={workspaceId} current="SECTIONS" salary={ctx.permissions.has("PAYROLL_MANAGE")} />
      {editing && <SectionForm key={editing === "new" ? "new" : editing.id} workspaceId={workspaceId} section={editing === "new" ? null : editing} />}
      {(["TDS", "TCS"] as const).map((kind) => (
        <Card key={kind} className="mb-6 min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>{kind === "TDS" ? "TDS sections (section 393)" : "TCS sections (section 394)"}</CardTitle>
            <CardDescription>
              {kind === "TDS"
                ? "Rates are for individuals or HUFs / everyone else. Without a PAN the higher rate applies. Once a party's total for the year crosses the yearly limit, earlier bills are caught up."
                : "Collected on the invoice value including GST. Without a PAN the higher rate applies."}
            </CardDescription>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Section</TH>
                <TH className="text-right">Rate</TH>
                <TH className="text-right">No PAN</TH>
                <TH className="text-right">One bill over</TH>
                <TH className="pr-6 text-right">Year over</TH>
              </TR>
            </THead>
            <TBody>
              {sections.filter((s) => s.kind === kind).map((s) => (
                <TR key={s.id} className={s.isActive ? undefined : "opacity-60"}>
                  <TD className="pl-6">
                    {canEdit ? (
                      <Link href={`/w/${workspaceId}/tds/sections?edit=${s.id}`} className="font-medium hover:underline">
                        {s.name}
                      </Link>
                    ) : (
                      <span className="font-medium">{s.name}</span>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {s.section}
                      {s.oldSection ? ` · was ${s.oldSection}` : ""}
                      {s.paymentCode ? ` · code ${s.paymentCode}` : ""}
                    </span>
                    {!s.isActive && <Badge variant="muted" className="mt-1">Not in use</Badge>}
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular">{rates(s)}</TD>
                  <TD className="whitespace-nowrap text-right tabular">{s.rateNoPan}%</TD>
                  <TD className="whitespace-nowrap text-right tabular">{money(s.thresholdSingle)}</TD>
                  <TD className="whitespace-nowrap pr-6 text-right tabular">
                    {money(s.thresholdYear)}
                    {s.onExcess && <span className="block text-xs text-muted-foreground">on the excess</span>}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      ))}
    </>
  );
}
