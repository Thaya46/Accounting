import { HardDriveUpload } from "lucide-react";
import { copyNowAction, testStorageAction } from "@/app/admin/settings/outside-actions";
import { InlineAction } from "@/app/w/[workspaceId]/payroll/inline-action";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { formatDateTime } from "@/lib/dates";
import { outsideState } from "@/lib/workspaces/outside-copies";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium break-words">{children}</dd>
    </div>
  );
}

const Var = ({ children }: { children: string }) => <code className="rounded bg-muted px-1 py-0.5 text-xs break-all">{children}</code>;

/** Platform Settings: whether the automatic backups are also copied to storage outside the database. */
export async function OutsideCopiesCard({ timeZone }: { timeZone: string }) {
  const s = await outsideState();
  const wrong = s.problem ?? (s.missing.length ? `Still to be set in Vercel: ${s.missing.join(", ")}.` : null);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HardDriveUpload className="h-4 w-4 text-primary" /> Backup copies outside the site
        </CardTitle>
        <CardDescription>Automatic backups are kept in the same database as the books. A copy elsewhere survives losing that database.</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="divide-y">
          <Row label="Status">
            <Badge variant={s.storage && !s.error ? "success" : "warning"}>{!s.storage ? "Not set up" : s.error ? "Last copy failed" : "Set up"}</Badge>
          </Row>
          {s.storage && (
            <>
              <Row label="Bucket">{s.storage.bucket}</Row>
              <Row label="Place">{s.storage.place ?? s.storage.region}</Row>
              <Row label="Last copy">{s.last ? formatDateTime(s.last.outsideAt!, timeZone) : "None yet"}</Row>
              <Row label="Waiting to be copied">{s.waiting}</Row>
            </>
          )}
          <Row label="Automatic backups on">
            {s.on} of {s.businesses} {s.businesses === 1 ? "business" : "businesses"}
          </Row>
        </dl>

        {wrong && (
          <Alert variant="warning" className="mt-3">
            {wrong}
          </Alert>
        )}
        {s.storage && s.error && (
          <Alert variant="danger" className="mt-3">
            {s.error} It is tried again by the next daily job.
          </Alert>
        )}
        {s.storage && !s.storage.place && (
          <Alert variant="warning" className="mt-3">
            BIZACC doesn&apos;t know where the region {s.storage.region} is. Indian companies are asked to keep a daily backup on a server in India.
          </Alert>
        )}
        {s.storage && !s.on && (
          <Alert variant="warning" className="mt-3">
            No business has automatic backups turned on, so there is nothing to copy. Each one turns them on in its Workspace Settings, under Backup.
          </Alert>
        )}

        {s.storage ? (
          <>
            <div className="mt-4 flex flex-col items-start gap-2">
              <InlineAction action={testStorageAction} variant="outline">
                Test the storage
              </InlineAction>
              {s.waiting > 0 && (
                <InlineAction action={copyNowAction} variant="outline">
                  Copy them now
                </InlineAction>
              )}
            </div>
            <p className="mt-4 text-xs text-muted-foreground">
              Backups can only be restored with this site&apos;s <Var>APP_ENCRYPTION_KEY</Var>. Keep a copy of it somewhere safe outside Vercel. Copies are never deleted from here: the
              storage&apos;s own rules decide how long they are kept.
            </p>
          </>
        ) : (
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer font-medium">How to set it up</summary>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-muted-foreground">
              <li>Open an account with a storage service that has servers in India, such as Amazon S3 in Mumbai, and make a private bucket.</li>
              <li>Make an access key that may only add files to that bucket.</li>
              <li>
                In Vercel open the project, then Settings → Environment Variables. Add <Var>BACKUP_STORAGE_REGION</Var> (for Mumbai <Var>ap-south-1</Var>), <Var>BACKUP_STORAGE_BUCKET</Var>,{" "}
                <Var>BACKUP_STORAGE_KEY_ID</Var> and <Var>BACKUP_STORAGE_SECRET</Var>. For a service other than Amazon also add its address as <Var>BACKUP_STORAGE_ENDPOINT</Var>.
              </li>
              <li>Redeploy, then come back here and press Test the storage.</li>
            </ol>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
