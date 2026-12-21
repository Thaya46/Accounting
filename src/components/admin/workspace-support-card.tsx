import Link from "next/link";
import { ArrowRight, Headset, LogOut } from "lucide-react";
import { openSupportAction, endSupportAction } from "@/app/admin/workspaces/[workspaceId]/support-actions";
import type { SupportVisitRow } from "@/lib/admin/support";
import { formatDateTime } from "@/lib/dates";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { Alert, FormField } from "@/components/ui/feedback";

const STATE: Record<SupportVisitRow["state"], { label: string; variant: "success" | "muted" | "outline" }> = {
  open: { label: "In progress", variant: "success" },
  ended: { label: "Ended", variant: "muted" },
  "signed-out": { label: "Signed out", variant: "outline" },
};

/** Remote support: the Super Admin enters the workspace with full access; every visit is in its audit log. */
export function WorkspaceSupportCard({
  workspaceId,
  workspaceName,
  status,
  isMember,
  visits,
  notice,
  timeZone,
}: {
  workspaceId: string;
  workspaceName: string;
  status: "ACTIVE" | "SUSPENDED" | "ARCHIVED";
  isMember: boolean;
  visits: SupportVisitRow[];
  notice: "open" | "ended" | null;
  timeZone: string;
}) {
  const mine = visits.find((v) => v.mine);
  return (
    <Card id="support" className="scroll-mt-24">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Headset className="h-4 w-4 text-primary" aria-hidden /> Remote support
        </CardTitle>
        <CardDescription>Open this workspace with full access to help its users. Each visit is recorded in the workspace&apos;s audit log, where its admins can see it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {notice === "open" && !mine && <Alert variant="info" title="Open a support visit first">Start a visit here to enter {workspaceName}.</Alert>}
        {notice === "ended" && !mine && <Alert variant="success" title="Support visit ended">The end of the visit is recorded in the workspace&apos;s audit log.</Alert>}
        {isMember ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">You are a member of this workspace, so you go in as yourself.</p>
            <Button asChild size="sm"><Link href={`/w/${workspaceId}/dashboard`}>Go to workspace <ArrowRight /></Link></Button>
          </div>
        ) : status === "ARCHIVED" ? (
          <p className="text-sm text-muted-foreground">Archived workspaces are closed. Activate it to open it for support.</p>
        ) : mine ? (
          <div className="space-y-3">
            <p className="text-sm">You are inside on a support visit since {formatDateTime(mine.startedAt, timeZone)}.</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm"><Link href={`/w/${workspaceId}/dashboard`}>Go to workspace <ArrowRight /></Link></Button>
              <form action={endSupportAction.bind(null, workspaceId)}>
                <Button type="submit" variant="outline" size="sm"><LogOut /> End visit</Button>
              </form>
            </div>
          </div>
        ) : (
          <ActionForm action={openSupportAction.bind(null, workspaceId)} className="space-y-3">
            {status === "SUSPENDED" && <p className="text-xs text-muted-foreground">The workspace is suspended: its members can&apos;t sign in, but support can still open it.</p>}
            <FormField label="What are you helping with?" htmlFor="support-note" hint="Optional. Shown with the visit in the audit log.">
              <Textarea id="support-note" name="note" rows={2} maxLength={300} placeholder="e.g. Fixing the opening balances they asked about" />
            </FormField>
            <SubmitButton size="sm"><Headset /> Open workspace</SubmitButton>
          </ActionForm>
        )}
        {visits.length > 0 && (
          <div className="border-t border-border/70 pt-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recent visits</p>
            <ul className="space-y-2">
              {visits.map((v) => (
                <li key={v.id} className="text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{v.name}</span>
                    <Badge variant={STATE[v.state].variant}>{STATE[v.state].label}</Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {formatDateTime(v.startedAt, timeZone)}
                    {v.endedAt ? ` – ${formatDateTime(v.endedAt, timeZone)}` : ""}
                  </p>
                  {v.note && <p className="text-muted-foreground">“{v.note}”</p>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
