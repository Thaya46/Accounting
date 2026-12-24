import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { setupChecklist } from "@/lib/workspaces/setup";
import { cn } from "@/lib/utils";
import { hideSetupAction } from "@/app/w/[workspaceId]/setup/actions";
import { InlineAction } from "@/app/w/[workspaceId]/payroll/inline-action";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function SetupProgress({ done, total, className }: { done: number; total: number; className?: string }) {
  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-muted", className)} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Setup steps done">
      <div className="h-full rounded-full bg-brand" style={{ width: `${total ? (done / total) * 100 : 100}%` }} />
    </div>
  );
}

/** The next setup steps on the dashboard, for whoever manages the settings, until all are done or it is hidden. */
export async function SetupCard({ ctx, className }: { ctx: WorkspaceContext; className?: string }) {
  if (!ctx.permissions.has("SETTINGS_MANAGE") || ctx.workspace.settings?.setupHidden) return null;
  const list = await setupChecklist(ctx);
  if (!list.next.length) return null;
  const ws = ctx.workspace.id;
  return (
    <Card className={className}>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>Finish setting up</CardTitle>
          <CardDescription className="mt-1">
            {list.done} of {list.total} steps done.
          </CardDescription>
        </div>
        <InlineAction action={hideSetupAction.bind(null, ws, true)} className="text-muted-foreground">
          Hide this
        </InlineAction>
      </CardHeader>
      <CardContent className="space-y-4">
        <SetupProgress done={list.done} total={list.total} />
        <ul className="grid gap-x-8 gap-y-3 md:grid-cols-3">
          {list.next.slice(0, 3).map((s) => (
            <li key={s.id} className="text-sm">
              {s.links[0] ? (
                <Link href={s.links[0].href} className="font-medium text-primary hover:underline">
                  {s.title}
                </Link>
              ) : (
                <span className="font-medium">{s.title}</span>
              )}
              <span className="mt-0.5 block text-muted-foreground">{s.why}</span>
            </li>
          ))}
        </ul>
        <Button asChild size="sm" variant="outline">
          <Link href={`/w/${ws}/setup`}>
            See all the steps <ArrowRight />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}
