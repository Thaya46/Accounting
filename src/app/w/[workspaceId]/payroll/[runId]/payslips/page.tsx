import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { payRunView } from "@/lib/accounting/payroll";
import { emailedNote, payslipList } from "@/lib/accounting/payslip-email";
import { BulkEmail } from "@/components/accounting/bulk-email";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { emailPayslipAction } from "../../actions";

export const metadata = { title: "Email payslips" };
export const maxDuration = 60;

export default async function EmailPayslips({ params }: { params: Promise<{ workspaceId: string; runId: string }> }) {
  const { workspaceId: ws, runId } = await params;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const run = await payRunView(ctx, runId);
  if (!run) notFound();
  const people = run.status === "POSTED" ? await payslipList(ctx, runId) : [];
  return (
    <>
      <Link href={`/w/${ws}/payroll/${runId}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Salaries for {run.label}
      </Link>
      <PageHeader title={`Email the ${run.label} payslips`} description="Each employee gets a link to their own payslip." />
      {run.status !== "POSTED" ? (
        <Alert variant="info">Post the pay run, and have it approved if that applies, before emailing payslips.</Alert>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Employees</CardTitle>
            <CardDescription>The email doesn&apos;t say how much they are paid. The link asks for their PAN, or their date of birth when no PAN is saved, and works for 90 days. A new address is saved for next time.</CardDescription>
          </CardHeader>
          <CardContent>
            <BulkEmail
              one="payslip" many="payslips" send={emailPayslipAction.bind(null, ws)}
              items={people.map((p) => ({ id: p.id, name: p.name, email: p.email ?? p.emailedTo ?? "", sent: emailedNote(p.emailedAt, p.emailedTo), problem: p.lock ? null : "Save their PAN or date of birth first: the link asks for it." }))}
            />
          </CardContent>
        </Card>
      )}
    </>
  );
}
