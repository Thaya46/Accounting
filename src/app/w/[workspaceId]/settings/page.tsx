import { requireWorkspace } from "@/lib/auth/guards";
import { PeriodLock } from "./period";
import { InvoiceProfileCard } from "./invoice-profile";
import { prisma } from "@/lib/db";
import { previewDocumentNumber } from "@/lib/accounting/billing";
import { isoDate,todayInTimeZone,formatDateTime } from "@/lib/dates";
import { serializeSettings, serializeWorkspaceInfo } from "@/lib/workspace-admin/settings";
import { PageHeader } from "@/components/ui/feedback";
import { SettingsClient } from "@/components/workspace-admin/settings/settings-client";
import { BackupCard } from "./backup";
import { isAutoBackupMode, listAutoBackups } from "@/lib/workspaces/auto-backup";
import { outsideStorage } from "@/lib/workspaces/outside-storage";
import { previewTradeNumber } from "@/lib/accounting/trade-documents";
import { TRADE_KINDS, type TradeKind } from "@/lib/accounting/trade-kinds";

export const metadata = { title: "Workspace Settings" };

export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "SETTINGS_MANAGE");
  const settings = serializeSettings(ctx.workspace.settings);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [invoiceProfile, sales, credit, debit, ...trade] = await Promise.all([
    prisma.invoiceProfile.findUnique({ where: { workspaceId } }),
    previewDocumentNumber(workspaceId, "SALES", today, ctx.workspace.fyStartMonth),
    previewDocumentNumber(workspaceId, "CREDIT_NOTE", today, ctx.workspace.fyStartMonth),
    previewDocumentNumber(workspaceId, "DEBIT_NOTE", today, ctx.workspace.fyStartMonth),
    ...TRADE_KINDS.map((k) => previewTradeNumber(workspaceId, k, today, ctx.workspace.fyStartMonth)),
  ]);
  const approvers = await prisma.workspaceMembership.findMany({
    where: {
      workspaceId, status: "ACTIVE", user: { status: "ACTIVE" },
      OR: [{ role: { permissions: { some: { permission: { key: "TRANSACTION_APPROVE" } } } } }, { permissions: { some: { permission: { key: "TRANSACTION_APPROVE" } } } }],
    },
    select: { user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  const outside = outsideStorage();
  const updatedLabel = ctx.workspace.settings ? formatDateTime(ctx.workspace.settings.updatedAt, ctx.workspace.timeZone) : null;

  return (
    <>
      <PageHeader title="Workspace Settings" description="Accounting rules, approval workflow, security and email preferences for this workspace." />
      <PeriodLock workspaceId={workspaceId} closedThrough={ctx.workspace.settings?.closedThrough ? isoDate(ctx.workspace.settings.closedThrough) : ""} today={today}/>
      <InvoiceProfileCard workspaceId={workspaceId} profile={invoiceProfile} nextNumbers={{ sales, credit, debit, trade: Object.fromEntries(TRADE_KINDS.map((k, i) => [k, trade[i]])) as Record<TradeKind, string> }} />
      <SettingsClient workspaceId={ctx.workspace.id} workspace={serializeWorkspaceInfo(ctx.workspace)} settings={settings} updatedLabel={updatedLabel} approvers={approvers.map((a) => a.user.name)} />
      {ctx.permissions.has("DATA_BACKUP") && (
        <BackupCard
          workspaceId={workspaceId}
          auto={{ mode: isAutoBackupMode(ctx.workspace.settings?.autoBackup) ? ctx.workspace.settings.autoBackup : "OFF", keep: ctx.workspace.settings?.autoBackupKeep ?? 7 }}
          stored={await listAutoBackups(workspaceId)}
          outside={outside.storage && { place: outside.storage.place }}
          timeZone={ctx.workspace.timeZone}
          canManage
        />
      )}
    </>
  );
}
