/** Printing many documents in one go: which ones, and which copies of each. */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { isService } from "./invoice-math";
import { loadInvoiceDocument, type InvoiceDocument } from "./invoice-document";
import { loadVoucher, type VoucherDocument } from "./voucher-document";

export const PRINT_KINDS = { SALES: "Sales invoices", CREDIT_NOTE: "Credit notes", DEBIT_NOTE: "Debit notes", RECEIPT: "Receipts", PAYMENT: "Payments" } as const;
export type PrintKind = keyof typeof PRINT_KINDS;
export const isPrintKind = (k: unknown): k is PrintKind => typeof k === "string" && Object.hasOwn(PRINT_KINDS, k);
/** More than this in one page is slow to open and print. */
export const MAX_PRINT = 100;

/**
 * The copies of a tax invoice (CGST rule 48): three for goods (recipient, transporter, supplier) and two for
 * services (recipient, supplier). Notes go out in two.
 */
export function copiesOf(doc: Pick<InvoiceDocument, "kind"> & { lines: { hsn: string | null }[] }, all: boolean): string[] {
  if (!all) return ["Original for recipient"];
  const goods = doc.kind === "SALES" && doc.lines.some((l) => !isService(l.hsn));
  return goods ? ["Original for recipient", "Duplicate for transporter", "Triplicate for supplier"] : ["Original for recipient", "Duplicate for supplier"];
}

export async function printable(workspaceId: string, f: { kind: PrintKind; from: Date; to: Date; party?: string }) {
  const where: Prisma.TransactionWhereInput = { workspaceId, voucherType: f.kind, status: "POSTED", date: { gte: f.from, lte: f.to }, ...(f.party ? { partyLedgerId: f.party } : {}) };
  const [rows, count] = await Promise.all([
    prisma.transaction.findMany({
      where, orderBy: [{ date: "asc" }, { number: "asc" }], take: 500,
      select: { id: true, number: true, date: true, invoiceNumber: true, reference: true, amount: true, currency: true, partyName: true, partyLedger: { select: { name: true } } },
    }),
    prisma.transaction.count({ where }),
  ]);
  return { rows, count };
}

export type PrintItem = { id: string } & ({ invoice: InvoiceDocument } | { voucher: VoucherDocument });

/** The documents to print, in the order asked, a few at a time so the database isn't swamped. */
export async function loadForPrint(ctx: WorkspaceContext, ids: string[]): Promise<PrintItem[]> {
  const wanted = [...new Set(ids)].slice(0, MAX_PRINT);
  const found = await prisma.transaction.findMany({ where: { id: { in: wanted }, workspaceId: ctx.workspace.id, voucherType: { in: Object.keys(PRINT_KINDS) } }, select: { id: true, voucherType: true } });
  const kind = new Map(found.map((t) => [t.id, t.voucherType]));
  const out: PrintItem[] = [];
  const list = wanted.filter((id) => kind.has(id));
  for (let i = 0; i < list.length; i += 3) {
    out.push(...(await Promise.all(list.slice(i, i + 3).map(async (id): Promise<PrintItem | null> => {
      if (kind.get(id) === "RECEIPT" || kind.get(id) === "PAYMENT") {
        const voucher = await loadVoucher(ctx, id);
        return voucher && { id, voucher };
      }
      const invoice = await loadInvoiceDocument(ctx, id);
      return invoice && { id, invoice };
    }))).filter((x) => x !== null));
  }
  return out;
}
