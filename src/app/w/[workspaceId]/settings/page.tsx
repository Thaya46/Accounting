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

export const metadata = { title: "Workspace Settings" };

export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "SETTINGS_MANAGE");
  const settings = serializeSettings(ctx.workspace.settings);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [invoiceProfile, sales, credit, debit] = await Promise.all([
    prisma.invoiceProfile.findUnique({ where: { workspaceId } }),
    previewDocumentNumber(workspaceId, "SALES", today, ctx.workspace.fyStartMonth),
    previewDocumentNumber(workspaceId, "CREDIT_NOTE", today, ctx.workspace.fyStartMonth),
    previewDocumentNumber(workspaceId, "DEBIT_NOTE", today, ctx.workspace.fyStartMonth),
  ]);
  const updatedLabel = ctx.workspace.settings ? formatDateTime(ctx.workspace.settings.updatedAt, ctx.workspace.timeZone) : null;

  return (
    <>
      <PageHeader title="Workspace Settings" description="Accounting rules, approval workflow, security and email preferences for this workspace." />
      <PeriodLock workspaceId={workspaceId} closedThrough={ctx.workspace.settings?.closedThrough ? isoDate(ctx.workspace.settings.closedThrough) : ""} today={today}/>
      <InvoiceProfileCard workspaceId={workspaceId} profile={invoiceProfile} nextNumbers={{ sales, credit, debit }} />
      <SettingsClient workspaceId={ctx.workspace.id} workspace={serializeWorkspaceInfo(ctx.workspace)} settings={settings} updatedLabel={updatedLabel} />
      {ctx.permissions.has("DATA_BACKUP") && <BackupCard workspaceId={workspaceId} />}
    </>
  );
}
