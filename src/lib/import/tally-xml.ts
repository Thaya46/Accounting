/**
 * Tally vouchers for the Vouchers tab, which maps each ledger by hand and keeps only the ledger entries.
 * The From Tally tab (tally/) brings in the masters, items, GST and bill references as well.
 */
import { dec, money2 } from "@/lib/money";
import type { CanonicalExport } from "@/lib/export/canonical-schema";
import { looksLikeTally, readTallyNow } from "./tally/file";

/** BIZACC's transaction type for a Tally voucher type name. */
export function canonicalTypeFor(voucherType: string): "expense" | "income" | "transfer" | "journal" {
  const t = voucherType.toLowerCase();
  if (t.includes("payment")) return "expense";
  if (t.includes("receipt")) return "income";
  if (t.includes("contra")) return "transfer";
  if (t.includes("sales")) return "income";
  if (t.includes("purchase")) return "expense";
  return "journal";
}

export const isTallyXml = (text: string) => looksLikeTally(text);

export function parseTallyXml(xml: string): CanonicalExport {
  const file = readTallyNow([{ name: "The file", text: xml }]);
  return {
    schemaVersion: "1.0",
    exportType: "accounting_transactions",
    workspace: { workspaceId: "tally-imported", workspaceName: file.company || "Tally Import", currency: "INR" },
    // A stock journal moves items only: there is nothing in it for the ledgers.
    transactions: file.vouchers.filter((v) => v.base !== "STOCK_JOURNAL").map((v, i) => {
      const total = v.lines.reduce((s, l) => (dec(l.amount).gt(0) ? s.plus(l.amount) : s), dec(0));
      return {
        transactionId: v.number || `TALLY-${i + 1}`,
        transactionDate: v.date,
        type: canonicalTypeFor(v.type),
        amount: money2(total),
        currency: "INR",
        exchangeRate: "1",
        description: v.narration || `${v.type} Voucher #${v.number || i + 1}`,
        category: null,
        paymentMethod: v.type,
        reference: v.number || null,
        notes: `Imported from Tally (${v.type})`,
        counterparty: null,
        isAdjustment: false,
        status: "posted" as const,
        journalLines: v.lines.map((l) => {
          const name = l.ledger || "Suspense A/c";
          return { accountCode: name, accountName: name, debit: money2(dec(l.amount).gt(0) ? l.amount : 0), credit: money2(dec(l.amount).lt(0) ? dec(l.amount).neg() : 0), description: null };
        }),
        audit: { createdBy: { userId: "tally-import", name: "Tally XML" }, createdAt: new Date().toISOString(), source: "import" as const },
      };
    }),
  };
}
