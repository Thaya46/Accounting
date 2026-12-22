import Link from "next/link";
import { ArrowLeft, Warehouse } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { stockOnHand } from "@/lib/accounting/stock";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { saveGodownAction } from "../actions";

export const metadata = { title: "Godowns" };

export default async function Godowns({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string }> }) {
  const { workspaceId } = await params;
  const { edit } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const canManage = ctx.permissions.has("ACCOUNTS_MANAGE");
  const [godowns, onHand] = await Promise.all([
    prisma.godown.findMany({ where: { workspaceId }, orderBy: [{ isActive: "desc" }, { createdAt: "asc" }] }),
    stockOnHand(workspaceId, todayInTimeZone(ctx.workspace.timeZone)),
  ]);
  const held = (id: string) => [...onHand.values()].filter((i) => !(i.byGodown.get(id)?.isZero() ?? true)).length;
  const editing = canManage && edit ? godowns.find((g) => g.id === edit) : undefined;

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Inventory
      </Link>
      <PageHeader title="Godowns" description="The places you keep stock: a warehouse, a shop, a branch. Every invoice and bill line with a stock item says which godown it leaves or enters." />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader>
            <CardTitle>Godowns</CardTitle>
            <CardDescription>Stock goes to the first active godown unless you pick another.</CardDescription>
          </CardHeader>
          {godowns.length ? (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Name</TH>
                  <TH>Items held today</TH>
                  <TH className="pr-6 text-right">{canManage ? "" : "Status"}</TH>
                </TR>
              </THead>
              <TBody>
                {godowns.map((g) => (
                  <TR key={g.id} className={g.isActive ? undefined : "opacity-60"}>
                    <TD className="pl-6">
                      <span className="font-medium">{g.name}</span>
                      {g.address && <span className="block text-xs text-muted-foreground">{g.address}</span>}
                    </TD>
                    <TD className="tabular">{held(g.id) || "—"}</TD>
                    <TD className="whitespace-nowrap pr-6 text-right">
                      {!g.isActive && <Badge variant="muted" className="mr-2">Inactive</Badge>}
                      {g.jobWorkerId && <Badge variant="info" className="mr-2">Job worker</Badge>}
                      {canManage && (
                        <Button asChild variant="ghost" size="sm">
                          <Link href={`/w/${workspaceId}/inventory/godowns?edit=${g.id}`}>Edit</Link>
                        </Button>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState icon={Warehouse} title="No godowns yet" description="A Main Location is made when you add your first stock item." />
          )}
        </Card>

        {canManage && (
          <Card>
            <CardHeader>
              <CardTitle>{editing ? `Edit ${editing.name}` : "Add a godown"}</CardTitle>
              {editing && (
                <CardDescription>
                  <Link href={`/w/${workspaceId}/inventory/godowns`} className="hover:underline">
                    Add a new one instead
                  </Link>
                </CardDescription>
              )}
            </CardHeader>
            <CardContent>
              <ActionForm key={editing?.id ?? "new"} action={saveGodownAction.bind(null, workspaceId)} className="grid gap-4">
                {editing && <input type="hidden" name="id" value={editing.id} />}
                <FormField label="Name" htmlFor="g-name" required>
                  <Input id="g-name" name="name" required maxLength={80} defaultValue={editing?.name} placeholder="e.g. Shop, Warehouse 2" />
                </FormField>
                <FormField label="Address" htmlFor="g-address">
                  <Input id="g-address" name="address" maxLength={200} defaultValue={editing?.address ?? ""} />
                </FormField>
                {editing && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="active" defaultChecked={editing.isActive} className="h-4 w-4 accent-[var(--primary)]" />
                    Active
                  </label>
                )}
                <SubmitButton>{editing ? "Save godown" : "Add godown"}</SubmitButton>
              </ActionForm>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
