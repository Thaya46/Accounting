import Link from "next/link";
import { ArrowLeft, Search } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { serialHistory, serialStock } from "@/lib/accounting/serials";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";

export const metadata = { title: "Serial numbers" };

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { workspaceId } = await params;
  const { q: raw } = await searchParams;
  const q = (raw ?? "").trim().slice(0, 40);
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const today = todayInTimeZone(ws.timeZone);
  const [items, godowns, inStock, found] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId, serialNumbers: true }, select: { id: true, name: true, unit: true }, orderBy: { name: "asc" } }),
    prisma.godown.findMany({ where: { workspaceId }, select: { id: true, name: true } }),
    serialStock(workspaceId),
    q ? serialHistory(workspaceId, q) : null,
  ]);
  const godownName = new Map(godowns.map((g) => [g.id, g.name]));
  const itemName = new Map(items.map((i) => [i.id, i.name]));
  // Units in stock, grouped by item and godown.
  const groups = new Map<string, { itemId: string; godownId: string; serials: string[] }>();
  for (const s of inStock) {
    const key = `${s.itemId}|${s.godownId}`;
    if (!groups.has(key)) groups.set(key, { itemId: s.itemId, godownId: s.godownId, serials: [] });
    groups.get(key)!.serials.push(s.serial);
  }
  const rows = [...groups.values()].sort((a, b) => (itemName.get(a.itemId) ?? "").localeCompare(itemName.get(b.itemId) ?? "") || (godownName.get(a.godownId) ?? "").localeCompare(godownName.get(b.godownId) ?? ""));

  const csv: CsvRows = [
    ["Serial numbers in stock", ws.companyName || ws.name],
    ["As of", today],
    [],
    ["Item", "Godown", "Serial number"],
    ...inStock.map((s) => [itemName.get(s.itemId) ?? "", godownName.get(s.godownId) ?? "", s.serial]),
  ];

  return (
    <>
      <PageHeader
        title="Serial numbers"
        description="Find any unit by its number to see where it is and every bill, invoice, note and stock journal it was on."
        actions={<ReportActions filename={`serial-numbers-${today}.csv`} rows={csv} />}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Button asChild variant="outline" size="sm">
          <Link href={`/w/${ws.id}/inventory`}>
            <ArrowLeft /> Stock summary
          </Link>
        </Button>
      </div>

      <Card className="mb-6 print:hidden">
        <CardContent className="pt-6">
          <form className="flex flex-wrap items-end gap-3" action={`/w/${ws.id}/inventory/serials`}>
            <label className="min-w-64 flex-1 space-y-1.5">
              <span className="text-sm font-medium">Serial number</span>
              <Input name="q" defaultValue={q} minLength={3} maxLength={40} placeholder="At least 3 characters, e.g. the last digits of an IMEI" className="font-mono uppercase" autoComplete="off" />
            </label>
            <Button type="submit">
              <Search /> Find
            </Button>
          </form>
        </CardContent>
      </Card>

      {found && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>Results for “{q.toUpperCase()}”</CardTitle>
            <CardDescription>
              {q.length < 3
                ? "Type at least 3 characters."
                : found.matches.length === 0
                  ? "No unit has a number like this."
                  : `${found.matches.length} ${found.matches.length === 1 ? "unit" : "units"}: ${found.matches.map((m) => `${m.serial} (${m.itemName}, ${m.place ? `in ${m.place}` : "not in stock"})`).join("; ")}.`}
            </CardDescription>
          </CardHeader>
          {found.events.length > 0 && (
            <CardContent>
              <Table>
                <THead>
                  <TR>
                    <TH>Date</TH>
                    <TH>Serial number</TH>
                    <TH>Item</TH>
                    <TH>Voucher</TH>
                    <TH>Party or note</TH>
                    <TH>Godown</TH>
                    <TH className="text-right">Movement</TH>
                  </TR>
                </THead>
                <TBody>
                  {found.events.map((e, i) => (
                    <TR key={i}>
                      <TD className="whitespace-nowrap">{formatDate(e.date)}</TD>
                      <TD className="font-mono text-xs">{e.serial}</TD>
                      <TD>{e.itemName}</TD>
                      <TD>
                        {e.href ? (
                          <Link className="text-primary hover:underline" href={`/w/${ws.id}${e.href}`}>
                            {e.label} {e.number}
                          </Link>
                        ) : (
                          `${e.label} ${e.number}`.trim()
                        )}
                      </TD>
                      <TD className="text-muted-foreground">{e.party ?? ""}</TD>
                      <TD>{e.godown}</TD>
                      <TD className="text-right">
                        <Badge variant={e.inward ? "success" : "secondary"}>{e.inward ? "In" : "Out"}</Badge>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          )}
        </Card>
      )}

      {items.length === 0 ? (
        <Card>
          <EmptyState
            title="No items kept by serial number"
            description="Switch on “Keep by serial number” for an item before it is used on vouchers. Then every bill, invoice, note and stock journal lists its units' numbers."
            action={
              <Button asChild>
                <Link href={`/w/${ws.id}/inventory/items`}>Open stock items</Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>In stock</CardTitle>
            <CardDescription>
              {inStock.length} {inStock.length === 1 ? "unit" : "units"} of {items.length} serial-numbered {items.length === 1 ? "item" : "items"}, including anything dated after today.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No serial-numbered units are in stock.</p>
            ) : (
              <Table>
                <THead>
                  <TR>
                    <TH>Item</TH>
                    <TH>Godown</TH>
                    <TH className="text-right">Units</TH>
                    <TH>Serial numbers</TH>
                  </TR>
                </THead>
                <TBody>
                  {rows.map((r) => (
                    <TR key={`${r.itemId}|${r.godownId}`}>
                      <TD className="font-medium">
                        <Link className="hover:underline" href={`/w/${ws.id}/inventory/items/${r.itemId}`}>
                          {itemName.get(r.itemId)}
                        </Link>
                      </TD>
                      <TD>{godownName.get(r.godownId)}</TD>
                      <TD className="text-right tabular">{r.serials.length}</TD>
                      <TD className="font-mono text-xs break-all">{r.serials.join(", ")}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
    </>
  );
}
