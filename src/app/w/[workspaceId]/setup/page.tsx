import Link from "next/link";
import { ArrowRight, Check, Circle } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { setupChecklist, type SetupStep } from "@/lib/workspaces/setup";
import { cn } from "@/lib/utils";
import { SetupProgress } from "@/components/dashboard/setup-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { InlineAction } from "../payroll/inline-action";
import { hideSetupAction, skipStepAction } from "./actions";

export const metadata = { title: "Set up" };

export default async function Setup({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const list = await setupChecklist(ctx);
  const wanted = list.steps.filter((s) => !s.skipped), skipped = list.steps.filter((s) => s.skipped);
  const row = (s: SetupStep) => (
    <li key={s.id} className="flex gap-4 py-5 first:pt-0 last:pb-0">
      <span className={cn("mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full", s.done ? "bg-income text-white" : "border-2 border-border text-transparent")}>
        {s.done ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Circle className="h-3 w-3" aria-hidden />}
        <span className="sr-only">{s.done ? "Done" : "To do"}</span>
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <p className={cn("font-medium", s.done && "text-muted-foreground")}>{s.title}</p>
          {!s.done && <p className="mt-0.5 text-sm text-muted-foreground">{s.why}</p>}
        </div>
        {s.warning && <Alert variant="warning">{s.warning}</Alert>}
        {!s.done && (
          <div className="flex flex-wrap items-center gap-2">
            {s.links.map((l) => (
              <Button key={l.label} asChild size="sm" variant="outline">
                <Link href={l.href}>
                  {l.label} <ArrowRight />
                </Link>
              </Button>
            ))}
            {s.links.length === 0 && <p className="w-full text-sm text-muted-foreground">Your role can&apos;t do this one. Ask a Workspace Admin.</p>}
            <InlineAction action={skipStepAction.bind(null, ws, s.id, true)} className={cn("text-muted-foreground", s.links.length === 0 && "-ml-3")}>
              Not needed
            </InlineAction>
          </div>
        )}
      </div>
    </li>
  );
  return (
    <>
      <PageHeader title="Set up" description={`What is worth doing before you rely on ${ctx.workspace.companyName}'s books. Steps tick themselves off once they are done.`} />
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{list.next.length === 0 ? "Everything is set up" : `${list.done} of ${list.total} done`}</CardTitle>
            <SetupProgress done={list.done} total={list.total} className="mt-3" />
          </CardHeader>
          <CardContent className="pt-3">
            <ul className="divide-y">{wanted.map(row)}</ul>
          </CardContent>
        </Card>
        {skipped.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Not needed</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2 text-sm">
                {skipped.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-3">
                    {s.title}
                    <InlineAction action={skipStepAction.bind(null, ws, s.id, false)}>Put it back</InlineAction>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
        {list.hidden && list.next.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            This list is hidden from the dashboard. <InlineAction action={hideSetupAction.bind(null, ws, false)}>Show it there</InlineAction>
          </div>
        )}
      </div>
    </>
  );
}
