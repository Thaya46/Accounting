import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BackupDownload } from "@/components/backup/backup-download";

/** Settings → Backup: download everything in this workspace as one file. */
export function BackupCard({ workspaceId }: { workspaceId: string }) {
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Backup</CardTitle>
        <CardDescription>
          One file with everything in this workspace: ledgers, vouchers, stock, payroll, GST returns, attachments, roles and the audit trail. Keep it somewhere safe: it holds salaries and
          PAN numbers.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-muted-foreground">
        <BackupDownload base={`/api/w/${workspaceId}/backup`} />
        <p>
          To restore it, ask your platform&apos;s Super Admin: it comes back as a new workspace beside this one, with the same people and roles. A backup can only be restored on this
          BIZACC site, and it can&apos;t be edited.
        </p>
      </CardContent>
    </Card>
  );
}
