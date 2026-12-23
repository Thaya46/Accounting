import Link from "next/link";
import { DoorOpen, RotateCcw, Users } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { EXIT_REASONS, serviceLabel } from "@/lib/accounting/benefit-rules";
import { gratuityView, settlementPreview } from "@/lib/accounting/benefits";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayrollTabs } from "../tabs";
import { InlineAction } from "../inline-action";
import { undoSettlementAction } from "../benefit-actions";
import { BookForm, SettleForm } from "./forms";

export const metadata = { title: "Gratuity and leaving" };

export default async function Gratuity({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ asOf?: string; leaving?: string; last?: string; why?: string }> }) {
  const { workspaceId: ws } = await params;
  const { asOf, leaving, last, why } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [v, people] = await Promise.all([
    gratuityView(ctx, asOf), prisma.employee.findMany({ where: { workspaceId: ws, exitReason: null, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, code: true, leaveDate: true } }),
  ]);
  const chosen = leaving ? people.find((p) => p.id === leaving) : null;
  const preview = chosen && last && why ? await settlementPreview(ctx, chosen.id, last, why) : null;
  const money = (x: string) => formatMoney(x, ctx.workspace.defaultCurrency, { decimals: true });
  const base = `/w/${ws}/payroll/gratuity`;

  return (
    <>
      <PageHeader title="Payroll" description="What gratuity is owed for service so far, and the final settlement when someone leaves." />
      <PayrollTabs workspaceId={ws} current="GRATUITY" />

      <Card className="mb-6" id="leaving">
        <CardHeader>
          <CardTitle>Someone is leaving</CardTitle>
          <CardDescription>Works out their gratuity and unused leave, and adds both to a month&apos;s salaries. Their salary stops on the last day.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {people.length ? (
            <form method="get" action={base} className="grid items-end gap-4 sm:grid-cols-4">
              <FormField label="Employee" htmlFor="x-who" required>
                <NativeSelect key={leaving ?? ""} id="x-who" name="leaving" required defaultValue={chosen?.id ?? ""}>
                  <option value="" disabled>
                    Choose
                  </option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.code})
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField label="Last day" htmlFor="x-last" required>
                <Input key={last ?? ""} id="x-last" name="last" type="date" required defaultValue={last ?? (chosen?.leaveDate ? chosen.leaveDate.toISOString().slice(0, 10) : today)} />
              </FormField>
              <FormField label="Reason" htmlFor="x-why" required>
                <NativeSelect key={why ?? ""} id="x-why" name="why" defaultValue={why ?? "RESIGNED"}>
                  {EXIT_REASONS.map((r) => (
                    <option key={r.key} value={r.key}>
                      {r.label}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <Button type="submit" variant={preview ? "outline" : undefined}>
                <DoorOpen /> Work out
              </Button>
            </form>
          ) : (
            <EmptyState icon={Users} title="No active employees" description="Add employees to work out what they are due." />
          )}
          {preview && <SettleForm key={`${preview.id}${preview.lastDay}${preview.reason}`} workspaceId={ws} p={preview} currency={ctx.workspace.defaultCurrency} />}
        </CardContent>
      </Card>

      {v.exits.length > 0 && (
        <Card className="mb-6" id="leavers">
          <CardHeader>
            <CardTitle>Final settlements</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {v.exits.map((e) => (
                <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div>
                    <span className="font-medium">{e.name}</span> <span className="font-mono text-xs text-muted-foreground">{e.code}</span> {e.paid && <Badge variant="success">In posted salaries</Badge>}
                    <span className="block text-xs text-muted-foreground">
                      {e.reason}, last day {formatDate(e.lastDay)}
                    </span>
                    <span className="mt-1 block">
                      {e.items.length ? `${e.items.map((i) => `${i.label} ${money(i.amount)}`).join(", ")}, with ${e.months.join(" and ")} salaries` : "Nothing due besides salary"}
                    </span>
                    {!e.paid && e.items.length > 0 && <span className="block text-xs text-muted-foreground">Gratuity is due by {formatDate(e.dueBy)}, within 30 days.</span>}
                  </div>
                  {!e.paid && (
                    <InlineAction action={undoSettlementAction.bind(null, ws, e.id)}>
                      <RotateCcw /> Undo
                    </InlineAction>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader>
            <CardTitle>Gratuity for service up to {formatDate(v.asOf)}</CardTitle>
            <CardDescription>
              15 days&apos; wages of 26 for each year, more than six months counting as a year, up to {money(v.ceiling)}. It becomes payable after five years, or one year on a fixed-term contract.
            </CardDescription>
          </CardHeader>
          {v.rows.length ? (
            <div className="overflow-x-auto">
              <Table className="min-w-[640px]">
                <THead>
                  <TR>
                    <TH className="min-w-44 pl-6">Employee</TH>
                    <TH>Service</TH>
                    <TH className="text-right">Years counted</TH>
                    <TH className="text-right">Monthly wages</TH>
                    <TH className="pr-6 text-right">Gratuity so far</TH>
                  </TR>
                </THead>
                <TBody>
                  {v.rows.map((r) => (
                    <TR key={`${r.employeeId}${r.leaving}`}>
                      <TD className="pl-6">
                        <span className="font-medium">{r.name}</span>
                        <span className="block text-xs text-muted-foreground">{r.why}</span>
                      </TD>
                      <TD className="whitespace-nowrap">{serviceLabel(r.service)}</TD>
                      <TD className="text-right tabular">{r.years}</TD>
                      <TD className="text-right tabular">{money(r.wages)}</TD>
                      <TD className="pr-6 text-right tabular">
                        {money(r.amount)}
                        {r.due && (
                          <Badge variant="info" className="ml-2">
                            Payable
                          </Badge>
                        )}
                      </TD>
                    </TR>
                  ))}
                  <TR className="bg-muted/50 font-semibold">
                    <TD className="pl-6">Total</TD>
                    <TD />
                    <TD />
                    <TD />
                    <TD className="pr-6 text-right tabular">{money(v.all)}</TD>
                  </TR>
                </TBody>
              </Table>
            </div>
          ) : (
            <CardContent>
              <EmptyState icon={Users} title="No employees yet" description="Gratuity builds up from the day each employee joins." />
            </CardContent>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Set aside in the books</CardTitle>
            <CardDescription>{money(v.provided)} is set aside now. Booking adds or takes off the difference, usually at the year end.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <BookForm key={v.asOf} workspaceId={ws} asOf={v.asOf} today={v.today} all={v.all} vested={v.vested} provided={v.provided} currency={ctx.workspace.defaultCurrency} canPost={ctx.permissions.has("TRANSACTION_CREATE")} />
            <p className="text-xs text-muted-foreground">Companies that must follow AS 15 or Ind AS 19 need an actuary&apos;s figure when there are many employees. Ask your auditor which applies.</p>
            {v.history.length > 0 && (
              <ul className="divide-y border-t pt-2 text-sm">
                {v.history.map((h) => (
                  <li key={h.id} className={`flex items-start justify-between gap-3 py-2 ${h.live ? "" : "opacity-60"}`}>
                    <span>
                      {h.entry ? (
                        <Link href={`/w/${ws}/transactions/${h.entry.id}`} className="text-primary hover:underline">
                          Entry {h.entry.number}
                        </Link>
                      ) : (
                        "Entry removed"
                      )}
                      <span className="block text-xs text-muted-foreground">
                        Up to {formatDate(h.asOf)}: {money(h.liability)}
                        {h.scope === "VESTED" && ", only those it is payable to"}
                      </span>
                    </span>
                    <span className="whitespace-nowrap text-right tabular">
                      {dec(h.change).gt(0) ? "+" : ""}
                      {money(h.change)}
                      {h.entry && h.entry.status !== "POSTED" && (
                        <span className="block">
                          <StatusBadge status={h.entry.status} />
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
