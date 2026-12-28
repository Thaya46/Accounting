import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { BackupDownload } from "@/components/backup/backup-download";
import { formatDateTime } from "@/lib/dates";
import { AUTO_KEEP, type AutoBackupMode, type StoredBackup } from "@/lib/workspaces/auto-backup";
import { saveAutoBackup } from "./backup-actions";

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Settings → Backup: download everything in this workspace as one file, now or from the automatic backups kept here. */
export function BackupCard({ workspaceId, auto, stored, outside, timeZone, canManage }: {
  workspaceId: string;
  auto: { mode: AutoBackupMode; keep: number };
  stored: StoredBackup[];
  /** The storage outside this site's database that each automatic backup is copied to, if one is set up. */
  outside: { place: string | null } | null;
  timeZone: string;
  canManage: boolean;
}) {
  const base = `/api/w/${workspaceId}/backup`;
  return (
    <Card className="mt-6">
      <CardHeader className="sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle>Backup</CardTitle>
          <CardDescription>
            One file with everything in this workspace: ledgers, vouchers, stock, payroll, GST returns, attachments, roles and the audit trail. Keep it somewhere safe: it holds salaries and
            PAN numbers.
          </CardDescription>
        </div>
        <Badge variant={auto.mode === "OFF" ? "secondary" : "success"} className="self-start whitespace-nowrap">
          {auto.mode === "OFF" ? "Automatic backups off" : auto.mode === "DAILY" ? "Backed up daily" : "Backed up weekly"}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-5 text-sm text-muted-foreground">
        <div className="space-y-3">
          <BackupDownload base={base} />
          <p>
            To restore it, ask your platform&apos;s Super Admin: it comes back as a new workspace beside this one, with the same people and roles. A backup can only be restored on this
            BIZACC site, and it can&apos;t be edited.
          </p>
        </div>

        <div className="space-y-3 border-t pt-4">
          <h3 className="font-medium text-foreground">Automatic backups</h3>
          <p>
            Made early each morning and kept here, so there is a recent copy even if no one remembers to download one. When the newest is made, the oldest beyond the number you keep is removed.{" "}
            {outside
              ? `Each one is also copied to separate storage${outside.place ? ` in ${outside.place}` : ""}, so it survives even if this site's database is lost.`
              : "They are kept in this site's own database, so download one now and then to keep a copy elsewhere too."}
          </p>
          {canManage && (
            <ActionForm action={saveAutoBackup.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-[12rem_10rem_auto] sm:items-end sm:justify-start">
              <FormField label="Make a backup" htmlFor="auto-backup">
                <NativeSelect id="auto-backup" name="autoBackup" defaultValue={auto.mode}>
                  <option value="OFF">Off</option>
                  <option value="DAILY">Every day</option>
                  <option value="WEEKLY">Every week</option>
                </NativeSelect>
              </FormField>
              <FormField label="Keep the newest" htmlFor="auto-keep">
                <Input id="auto-keep" name="keep" type="number" min={AUTO_KEEP.min} max={AUTO_KEEP.max} step={1} defaultValue={auto.keep} required />
              </FormField>
              <SubmitButton>Save</SubmitButton>
            </ActionForm>
          )}
          {stored.length > 0 ? (
            <ul className="divide-y rounded-md border">
              {stored.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                  <div>
                    <div className="font-mono text-xs text-foreground">{b.fileName}</div>
                    <div className="text-xs">
                      Made {formatDateTime(b.createdAt, timeZone)} · {mb(b.size)}
                    </div>
                    {(outside || b.outsideAt) && (
                      <div className="text-xs">{b.outsideAt ? `Copied outside the site ${formatDateTime(b.outsideAt, timeZone)}` : "Not copied outside the site yet"}</div>
                    )}
                  </div>
                  <BackupDownload base={base} stored={b} label="Download" variant="outline" />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs">{auto.mode === "OFF" ? "None kept." : "None yet: the first is made tomorrow morning."}</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
