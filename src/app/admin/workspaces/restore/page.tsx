import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { platformTimeZone } from "@/lib/admin/queries";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/feedback";
import { RestoreWorkspace } from "@/components/admin/restore-workspace";

export const metadata = { title: "Restore a workspace" };

export default async function RestorePage() {
  await requireSuperAdmin();
  const timeZone = await platformTimeZone();
  return (
    <>
      <PageHeader
        title="Restore from a backup"
        description="Brings a workspace back from a backup file, as a new workspace. Everything in the backup is restored: ledgers, vouchers, stock, payroll, GST returns, attachments, roles and the audit trail."
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link href="/admin/workspaces">
              <ArrowLeft /> All workspaces
            </Link>
          </Button>
        }
      />
      <RestoreWorkspace timeZone={timeZone} />
    </>
  );
}
