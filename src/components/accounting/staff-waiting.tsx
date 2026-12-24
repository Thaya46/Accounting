import Link from "next/link";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { claimsWaiting, mayReview } from "@/lib/accounting/expense-claims";
import { leaveRequestsWaiting } from "@/lib/accounting/leave-requests";
import { Alert } from "@/components/ui/feedback";

/** What employees sent that waits for the person looking: leave for payroll, expense claims for whoever books them. */
export async function StaffWaiting({ ctx, className }: { ctx: WorkspaceContext; className?: string }) {
  const ws = ctx.workspace.id;
  const [leave, claims] = await Promise.all([ctx.permissions.has("PAYROLL_MANAGE") ? leaveRequestsWaiting(ws) : 0, mayReview(ctx) ? claimsWaiting(ws) : 0]);
  if (!leave && !claims) return null;
  return (
    <Alert variant="info" title="Waiting for you" className={className}>
      <ul className="space-y-0.5">
        {leave > 0 && (
          <li>
            <Link href={`/w/${ws}/payroll/attendance/requests`} className="font-medium underline underline-offset-2">
              {leave} {leave === 1 ? "leave request" : "leave requests"}
            </Link>{" "}
            to decide
          </li>
        )}
        {claims > 0 && (
          <li>
            <Link href={`/w/${ws}/claims`} className="font-medium underline underline-offset-2">
              {claims} {claims === 1 ? "expense claim" : "expense claims"}
            </Link>{" "}
            to review
          </li>
        )}
      </ul>
    </Alert>
  );
}
