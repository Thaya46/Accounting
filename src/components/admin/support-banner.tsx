import Link from "next/link";
import { Headset, LogOut } from "lucide-react";
import { endSupportAction } from "@/app/admin/workspaces/[workspaceId]/support-actions";
import { Button } from "@/components/ui/button";

/** Shown to the Super Admin on every page while on a support visit. */
export function SupportBanner({ workspaceId, workspaceName, suspended }: { workspaceId: string; workspaceName: string; suspended: boolean }) {
  return (
    <div role="status" className="mb-6 flex flex-col gap-3 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between print:hidden">
      <p className="flex items-start gap-2">
        <Headset className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
        <span>
          <strong>Support visit:</strong> you are in {workspaceName} with full access. Everything you do is recorded in its audit log as BIZACC support.
          {suspended && " The workspace is suspended, so its members can't sign in."}
        </span>
      </p>
      <div className="flex shrink-0 gap-2">
        <Button asChild variant="ghost" size="sm"><Link href={`/admin/workspaces/${workspaceId}`}>Console</Link></Button>
        <form action={endSupportAction.bind(null, workspaceId)}>
          <Button type="submit" variant="outline" size="sm"><LogOut /> End visit</Button>
        </form>
      </div>
    </div>
  );
}
