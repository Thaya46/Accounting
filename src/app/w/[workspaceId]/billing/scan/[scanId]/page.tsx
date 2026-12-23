import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { billReaderReady } from "@/lib/ai/bill-reader";
import { openScan, type ScanPrefill } from "@/lib/accounting/bill-scans";
import { Card, CardContent } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { BillingForm } from "../../form";
import { billingFormProps } from "../../form-data";
import { AddSupplier, BillFile, ReadButton } from "./parts";

export const metadata = { title: "Enter a bill" };

const blank = (id: string, today: string): ScanPrefill => ({ id, party: "", partyGstin: "", partyAddress: "", place: "", registration: "", gst: "none", reference: "", date: today, due: "", account: "", roundOff: "", rcm: false, lines: [], printedTotal: "" });

export default async function EnterScan({ params }: { params: Promise<{ workspaceId: string; scanId: string }> }) {
  const { workspaceId, scanId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  if (!ctx.permissions.has("TRANSACTION_VIEW")) redirect(`/w/${workspaceId}/billing/scan`);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [scan, props] = await Promise.all([openScan(ctx, scanId), billingFormProps(ctx, today)]);
  if (!scan) notFound();
  if (scan.status === "ENTERED") redirect(scan.transactionId ? `/w/${workspaceId}/transactions/${scan.transactionId}` : `/w/${workspaceId}/billing/scan`);
  const file = `/api/w/${workspaceId}/bill-scans/${scan.id}`;
  const ready = billReaderReady();
  return (
    <>
      <Link href={`/w/${workspaceId}/billing/scan`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Bills to enter
      </Link>
      <PageHeader title="Enter a bill" description={scan.read ? "Check what was read against the bill, then save." : "Type in what the bill says."} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <BillFile url={file} name={scan.name} pdf={scan.contentType === "application/pdf"} />
        <div className="min-w-0 space-y-6">
          {scan.status === "FAILED" && <Alert variant="warning">{scan.problem}</Alert>}
          {(scan.read || ready) && (
            <Card>
              <CardContent className="space-y-3 pt-6">
                {scan.read &&
                  (scan.checks.length ? (
                    <ul className="space-y-2 text-sm">
                      {scan.checks.map((c, i) => {
                        const Icon = c.tone === "warning" ? TriangleAlert : Info;
                        return (
                          <li key={i} className="flex gap-2">
                            <Icon className={`mt-0.5 size-4 shrink-0 ${c.tone === "warning" ? "text-warning" : "text-muted-foreground"}`} aria-hidden />
                            <span>
                              {c.text}
                              {c.href && (
                                <>
                                  {" "}
                                  <Link href={c.href} className="font-medium underline">
                                    Open it
                                  </Link>
                                </>
                              )}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="flex gap-2 text-sm">
                      <CircleCheck className="mt-0.5 size-4 shrink-0 text-income" aria-hidden /> Everything was read, and the lines come to the bill&apos;s total.
                    </p>
                  ))}
                {ready && <ReadButton url={`${file}/read`} again={Boolean(scan.read)} />}
              </CardContent>
            </Card>
          )}
          {scan.newSupplier && <AddSupplier key={scan.newSupplier.name} workspaceId={workspaceId} supplier={scan.newSupplier} allowed={ctx.permissions.has("ACCOUNTS_MANAGE")} />}
          {/* A new reading fills the form in again. A supplier just added doesn't: the form picks it up by itself. */}
          <BillingForm key={scan.prefill ? JSON.stringify({ ...scan.prefill, party: "", account: "" }) : scan.id} {...props} scan={scan.prefill ?? blank(scan.id, today)} />
        </div>
      </div>
    </>
  );
}
