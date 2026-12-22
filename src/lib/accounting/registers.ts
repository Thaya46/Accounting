/**
 * Sales and purchase registers (Tally's Display › Account Books › Sales /
 * Purchase Register): month by month, then voucher by voucher. They're read
 * from the sales and purchase ledgers, so each month adds up to what the
 * Trading account shows, whether the voucher was billed here or imported.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { addDays, MONTH_NAMES, startOfMonth } from "@/lib/dates";
import { endOfMonth } from "@/lib/dashboard/periods";
import { Decimal, dec, money2 } from "@/lib/money";
import { currentEntrySql } from "./entry-filter";
import { isPurchaseLedger, isSalesLedger } from "./tally-reports";

export const REGISTER_KINDS = ["sales", "purchase"] as const;
export type RegisterKind = (typeof REGISTER_KINDS)[number];

/** The voucher types that are this register's documents, and the notes that reduce them. */
const DOCUMENTS: Record<RegisterKind, { doc: string; note: string }> = {
  sales: { doc: "SALES", note: "CREDIT_NOTE" },
  purchase: { doc: "PURCHASE", note: "DEBIT_NOTE" },
};

/** Most vouchers one page lists. */
export const REGISTER_VOUCHER_LIMIT = 2000;

async function registerLedgers(workspaceId: string, kind: RegisterKind) {
  const accounts = await prisma.account.findMany({ where: { workspaceId }, select: { id: true, type: true, code: true, name: true, group: { select: { name: true } } } });
  return accounts.filter(kind === "sales" ? isSalesLedger : isPurchaseLedger);
}

/** Sales are credits to the sales ledgers; purchases are debits to the purchase ledgers. */
const movement = (kind: RegisterKind) => (kind === "sales" ? Prisma.sql`l.credit - l.debit` : Prisma.sql`l.debit - l.credit`);

export type RegisterMonth = { month: string; label: string; from: string; to: string; vouchers: number; amount: string; running: string };

/** Each month of the period, with the vouchers in it, what they came to, and the running total. */
export async function registerMonths(workspaceId: string, kind: RegisterKind, from: string, to: string) {
  const ledgers = await registerLedgers(workspaceId, kind);
  const ids = ledgers.map((l) => l.id);
  const rows = ids.length
    ? await prisma.$queryRaw<{ month: string; vouchers: number; amount: Prisma.Decimal }[]>`
        SELECT to_char(e.date, 'YYYY-MM') AS month, COUNT(DISTINCT e.id)::int AS vouchers, SUM(${movement(kind)}) AS amount
        FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
        WHERE l."workspaceId" = ${workspaceId} AND l."accountId" = ANY(${ids}::text[]) AND e.date >= ${from}::date AND e.date <= ${to}::date AND ${currentEntrySql("e")}
        GROUP BY 1`
    : [];
  const found = new Map(rows.map((r) => [r.month, r]));
  const months: RegisterMonth[] = [];
  let running = new Decimal(0);
  for (let m = startOfMonth(from); m <= to; m = addDays(endOfMonth(m), 1)) {
    const key = m.slice(0, 7);
    const r = found.get(key);
    const amount = dec(r?.amount ?? 0);
    running = running.plus(amount);
    months.push({
      month: key,
      label: `${MONTH_NAMES[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`,
      from: m < from ? from : m,
      to: endOfMonth(m) > to ? to : endOfMonth(m),
      vouchers: r?.vouchers ?? 0,
      amount: money2(amount),
      running: money2(running),
    });
  }
  return { kind, from, to, ledgers: ledgers.map((l) => ({ id: l.id, code: l.code, name: l.name })), months, total: money2(running), vouchers: months.reduce((s, m) => s + m.vouchers, 0) };
}

export type RegisterVoucher = {
  entryId: string;
  date: string;
  /** The voucher behind the entry, to open it. Null for entries made without one. */
  transactionId: string | null;
  number: string;
  kind: "document" | "note" | "other";
  reversal: boolean;
  party: string | null;
  narration: string;
  /** What it put through the sales or purchase ledgers. */
  amount: string;
  /** For invoices, bills and notes made here: the GST and the document's value. */
  tax: string | null;
  total: string | null;
};

/** Every voucher that touched the register's ledgers in the period, oldest first. */
export async function registerVouchers(workspaceId: string, kind: RegisterKind, from: string, to: string) {
  const ids = (await registerLedgers(workspaceId, kind)).map((l) => l.id);
  if (!ids.length) return { vouchers: [] as RegisterVoucher[], more: false, total: "0.00" };
  const rows = await prisma.$queryRaw<
    {
      entryId: string; date: string; entryNumber: number; description: string; reference: string | null; amount: Prisma.Decimal;
      transactionId: string | null; txnNumber: number | null; reversal: boolean; voucherType: string | null; invoiceNumber: string | null;
      txnAmount: Prisma.Decimal | null; tax: Prisma.Decimal | null; party: string | null;
    }[]
  >`
    SELECT e.id AS "entryId", to_char(e.date, 'YYYY-MM-DD') AS date, e.number AS "entryNumber", e.description, e.reference,
      SUM(${movement(kind)}) AS amount,
      COALESCE(t.id, r.id) AS "transactionId", COALESCE(t.number, r.number) AS "txnNumber", (t.id IS NULL AND r.id IS NOT NULL) AS reversal,
      COALESCE(t."voucherType", r."voucherType") AS "voucherType", COALESCE(t."invoiceNumber", r."invoiceNumber") AS "invoiceNumber",
      COALESCE(t.amount, r.amount) AS "txnAmount",
      COALESCE(t."cgstAmount", r."cgstAmount", 0) + COALESCE(t."sgstAmount", r."sgstAmount", 0) + COALESCE(t."igstAmount", r."igstAmount", 0) AS tax,
      p.name AS party
    FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
      LEFT JOIN transactions t ON t."journalEntryId" = e.id
      LEFT JOIN transactions r ON r."reversalEntryId" = e.id
      LEFT JOIN accounts p ON p.id = COALESCE(t."partyLedgerId", r."partyLedgerId")
    WHERE l."workspaceId" = ${workspaceId} AND l."accountId" = ANY(${ids}::text[]) AND e.date >= ${from}::date AND e.date <= ${to}::date AND ${currentEntrySql("e")}
    GROUP BY e.id, t.id, r.id, p.name
    ORDER BY e.date, e.number
    LIMIT ${REGISTER_VOUCHER_LIMIT + 1}`;
  const { doc, note } = DOCUMENTS[kind];
  const vouchers = rows.slice(0, REGISTER_VOUCHER_LIMIT).map((r): RegisterVoucher => {
    const docKind = r.voucherType === doc ? "document" : r.voucherType === note ? "note" : "other";
    const sign = (docKind === "document" ? 1 : docKind === "note" ? -1 : 0) * (r.reversal ? -1 : 1);
    return {
      entryId: r.entryId,
      date: r.date,
      transactionId: r.transactionId,
      number: r.invoiceNumber ?? r.reference ?? (r.txnNumber !== null ? `#${r.txnNumber}` : `JE-${r.entryNumber}`),
      kind: docKind,
      reversal: r.reversal,
      party: r.party,
      narration: r.description,
      amount: money2(r.amount),
      tax: sign && r.tax !== null ? money2(dec(r.tax).times(sign)) : null,
      total: sign && r.txnAmount !== null ? money2(dec(r.txnAmount).times(sign)) : null,
    };
  });
  return { vouchers, more: rows.length > REGISTER_VOUCHER_LIMIT, total: money2(vouchers.reduce((s, v) => s.plus(dec(v.amount)), new Decimal(0))) };
}
