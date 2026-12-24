import type { Metadata } from "next";
import { cookies } from "next/headers";
import { PASS_COOKIE, passOpens, readShareToken } from "@/lib/share-links";
import { loadSharedInvoice } from "@/lib/accounting/invoice-document";
import { loadSharedOrder } from "@/lib/accounting/order-document";
import { payslipDoor, sharedPayslip } from "@/lib/accounting/payslip-email";
import { loadSharedVoucher } from "@/lib/accounting/voucher-document";
import { InvoiceSheet } from "@/components/print/invoice-sheet";
import { OrderSheet } from "@/components/print/order-sheet";
import { PayslipSheet } from "@/components/print/payslip-sheet";
import { VoucherSheet } from "@/components/print/voucher-sheet";
import { PrintButton } from "@/components/print/print-button";
import { PayslipDoor } from "./door";

export const metadata: Metadata = { title: "Document", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** A document sent by email: no sign-in, only what the signed link names, and only while it stays posted (or, for an order, isn't cancelled). */
export default async function SharedDocument({ params }: { params: Promise<{ token: string }> }) {
  const token = decodeURIComponent((await params).token);
  const link = readShareToken(token);
  if (link?.kind === "p" && !passOpens((await cookies()).get(PASS_COOKIE)?.value, link.transactionId)) {
    const door = await payslipDoor(link.workspaceId, link.transactionId);
    if (door) return <PayslipDoor token={token} company={door.company} lock={door.lock} />;
  }
  const invoice = link?.kind === "i" ? await loadSharedInvoice(link.workspaceId, link.transactionId) : null;
  const voucher = link?.kind === "v" ? await loadSharedVoucher(link.workspaceId, link.transactionId) : null;

  const order = link?.kind === "o" ? await loadSharedOrder(link.workspaceId, link.transactionId) : null;
  const slip = link?.kind === "p" && passOpens((await cookies()).get(PASS_COOKIE)?.value, link.transactionId) ? await sharedPayslip(link.workspaceId, link.transactionId) : null;
  const from = invoice?.supplier.name ?? voucher?.company.name ?? order?.company.name ?? slip?.company;

  if (!from) {
    return (
      <main className="grid min-h-dvh place-items-center bg-[#eef1f6] p-6 text-[#111827]">
        <div className="max-w-sm rounded-xl bg-white p-6 text-center shadow-lg">
          <h1 className="text-lg font-semibold">This link no longer works</h1>
          <p className="mt-2 text-sm text-[#4b5563]">It may have expired, or the document was cancelled. Please ask the sender for a new link.</p>
        </div>
      </main>
    );
  }
  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] items-center justify-between gap-3 px-4 print:hidden">
        <p className="text-sm text-[#4b5563]">Sent to you by {from}.</p>
        <PrintButton />
      </div>
      {invoice && <InvoiceSheet doc={invoice} />}
      {voucher && <VoucherSheet doc={voucher} shared />}
      {order && <OrderSheet doc={order} />}
      {slip && <PayslipSheet doc={slip} slip={slip.slips[0]} />}
    </div>
  );
}
