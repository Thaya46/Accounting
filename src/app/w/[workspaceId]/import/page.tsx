import { ArrowRightLeft, BookOpen, Boxes, FileSpreadsheet, ReceiptText } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireWorkspace } from "@/lib/auth/guards";
import { workspaceRef } from "@/lib/ids";
import { financialYearFor, isoDate, todayInTimeZone } from "@/lib/dates";
import { listImportJobs } from "@/lib/import/service";
import { PageHeader } from "@/components/ui/feedback";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlay";
import { ImportCenter } from "@/components/import/import-center";
import { MasterImport } from "@/components/import/master-import";
import { TallyImport } from "@/components/import/tally-import";

export const metadata = { title: "Import" };

const TABS = ["vouchers", "ledgers", "bills", "items", "tally"] as const;

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const [{ workspaceId }, { tab }] = await Promise.all([params, searchParams]);
  const ctx = await requireWorkspace(workspaceId, "DATA_IMPORT");
  const ws = ctx.workspace;
  const [accounts, categories, history] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId: ws.id, isActive: true }, select: { id: true, code: true, name: true, type: true }, orderBy: [{ type: "asc" }, { code: "asc" }] }),
    prisma.accountCategory.findMany({ where: { workspaceId: ws.id, isActive: true }, select: { id: true, name: true, kind: true }, orderBy: [{ kind: "asc" }, { name: "asc" }] }),
    listImportJobs(ctx, 50),
  ]);
  const masters = ctx.permissions.has("ACCOUNTS_MANAGE");
  const today = todayInTimeZone(ws.timeZone);
  const fyStart = financialYearFor(today, ws.fyStartMonth).from;
  const defaultDate = fyStart > today ? today : fyStart;
  const stockDate = ws.settings?.stockOpeningDate ? isoDate(ws.settings.stockOpeningDate) : null;
  const active = TABS.includes(tab as (typeof TABS)[number]) && (tab === "vouchers" || masters) ? (tab as string) : "vouchers";

  const vouchers = (
    <ImportCenter
      workspaceId={ws.id}
      workspaceLabel={`${ws.name} (${workspaceRef(ws.seq)})`}
      currency={ws.defaultCurrency}
      actorName={ctx.actor.name}
      canPost={ctx.permissions.has("TRANSACTION_POST")}
      accounts={accounts}
      categories={categories}
      history={history}
    />
  );
  return (
    <>
      <PageHeader
        title="Import"
        description="Bring in ledgers, stock items and vouchers from Excel, CSV, Tally XML or a BIZACC export. Every row is checked and shown to you before anything is created."
      />
      {masters ? (
        <Tabs defaultValue={active} className="space-y-6">
          <TabsList>
            <TabsTrigger value="vouchers">
              <FileSpreadsheet className="h-4 w-4" /> Vouchers
            </TabsTrigger>
            <TabsTrigger value="ledgers">
              <BookOpen className="h-4 w-4" /> Ledgers
            </TabsTrigger>
            <TabsTrigger value="bills">
              <ReceiptText className="h-4 w-4" /> Opening bills
            </TabsTrigger>
            <TabsTrigger value="items">
              <Boxes className="h-4 w-4" /> Stock items
            </TabsTrigger>
            <TabsTrigger value="tally">
              <ArrowRightLeft className="h-4 w-4" /> From Tally
            </TabsTrigger>
          </TabsList>
          <TabsContent value="vouchers">{vouchers}</TabsContent>
          <TabsContent value="ledgers">
            <MasterImport workspaceId={ws.id} kind="ledgers" currency={ws.defaultCurrency} today={today} defaultDate={defaultDate} fixedDate={null} />
          </TabsContent>
          <TabsContent value="bills">
            <MasterImport workspaceId={ws.id} kind="bills" currency={ws.defaultCurrency} today={today} defaultDate={defaultDate} fixedDate={null} />
          </TabsContent>
          <TabsContent value="items">
            <MasterImport workspaceId={ws.id} kind="items" currency={ws.defaultCurrency} today={today} defaultDate={stockDate ?? defaultDate} fixedDate={stockDate} />
          </TabsContent>
          <TabsContent value="tally">
            <TallyImport workspaceId={ws.id} currency={ws.defaultCurrency} today={today} defaultDate={defaultDate} stockDate={stockDate} canPost={ctx.permissions.has("TRANSACTION_POST") && ctx.permissions.has("TRANSACTION_CREATE")} />
          </TabsContent>
        </Tabs>
      ) : (
        vouchers
      )}
    </>
  );
}
