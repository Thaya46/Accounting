import { UserRoundX } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { employeeOf } from "@/lib/accounting/staff";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";

/** The signed-in person and the employee they are here, if any. */
export async function loadMe(workspaceId: string) {
  const ctx = await requireWorkspace(workspaceId);
  return { ctx, me: ctx.support ? null : await employeeOf(workspaceId, ctx.user.id) };
}

export function NotLinked({ company }: { company: string }) {
  return (
    <Card>
      <EmptyState icon={UserRoundX} title="Your login isn't linked to an employee record yet" description={`Your payslips, leave and expense claims show here once it is. Ask whoever runs payroll at ${company} to link your login on the Employees page.`} />
    </Card>
  );
}
