import { requireWorkspace } from "@/lib/auth/guards";
import { employeeOf } from "@/lib/accounting/staff";
import { HELP, mayRead } from "@/lib/help/topics";
import { PageHeader } from "@/components/ui/feedback";
import { HelpBrowser } from "./browser";

export const metadata = { title: "Help" };

export default async function Help({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws);
  const who = { permissions: ctx.permissions, employee: Boolean(await employeeOf(ws, ctx.user.id)) };
  const { q } = await searchParams;
  return (
    <>
      <PageHeader title="Help" description="How to do things in BIZACC. On any page, the ? at the top (or F1) shows the help for that page." />
      <HelpBrowser workspaceId={ws} topics={HELP.filter((t) => mayRead(t, who))} initial={typeof q === "string" ? q.slice(0, 120) : ""} />
    </>
  );
}
