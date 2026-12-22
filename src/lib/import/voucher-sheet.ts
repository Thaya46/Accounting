/**
 * Vouchers from a spreadsheet: one row per ledger line, as Tally's Day Book and
 * most accounting programs export them. Rows are grouped into vouchers, then go
 * through the same preview as JSON and Tally XML files (ledger mapping,
 * duplicate checks, balance checks).
 *
 * A row starts a new voucher when it has a date and either a new voucher number,
 * or no number and the voucher before it already balances. A row with no date
 * continues the voucher above it, the way Tally writes multi-line vouchers.
 */
import { createHash } from "node:crypto";
import type { CanonicalExport, CanonicalTransaction } from "@/lib/export/canonical-schema";
import { statementDate } from "@/lib/accounting/statement-parse";
import { dec, Decimal, money2 } from "@/lib/money";
import type { ParseResult } from "./analyze";
import { canonicalTypeFor } from "./tally-xml";
import { cell, findColumns, parseAmount, type ColumnSpec, type Table } from "./table";

export const VOUCHER_COLUMNS = {
  date: { label: "Date", aliases: ["Voucher date", "Vch date", "Txn date", "Transaction date", "Entry date"], required: true },
  type: { label: "Voucher type", aliases: ["Vch type", "Voucher", "Type"] },
  number: { label: "Voucher no", aliases: ["Voucher number", "Vch no", "Number", "Ref no", "Reference", "Ref"] },
  ledger: { label: "Ledger", aliases: ["Account", "Ledger name", "Account name", "Particulars", "Ledger code", "Account code"], required: true },
  debit: { label: "Debit", aliases: ["Dr", "Debit amount", "Dr amount"] },
  credit: { label: "Credit", aliases: ["Cr", "Credit amount", "Cr amount"] },
  amount: { label: "Amount", aliases: ["Value"] },
  side: { label: "Dr/Cr", aliases: ["Dr Cr", "Side"] },
  narration: { label: "Narration", aliases: ["Description", "Remarks", "Notes", "Memo"] },
} satisfies Record<string, ColumnSpec>;

const MAX_ERRORS = 100;

type Line = { ledger: string; debit: Decimal; credit: Decimal };
type Voucher = { row: number; date: string; type: string; number: string; narration: string; lines: Line[] };

const totals = (v: Voucher) => v.lines.reduce((t, l) => ({ dr: t.dr.plus(l.debit), cr: t.cr.plus(l.credit) }), { dr: new Decimal(0), cr: new Decimal(0) });
const balanced = (v: Voucher) => {
  const t = totals(v);
  return v.lines.length >= 2 && t.dr.eq(t.cr) && t.dr.gt(0);
};

export function vouchersFromTable(
  table: Table,
  source: { fileName: string; workspace: { ref: string; code: string; name: string; currency: string }; actor: { id: string; name: string } },
): ParseResult {
  const found = findColumns(table.rows, VOUCHER_COLUMNS);
  if ("missing" in found) {
    return { ok: false, errors: [{ path: "(file)", message: `Couldn't find the ${found.missing.map((m) => `“${m}”`).join(" and ")} column${found.missing.length === 1 ? "" : "s"}. Download the voucher template to see the headings BIZACC reads.` }] };
  }
  const { at, cols } = found;
  if (cols.debit < 0 && cols.credit < 0 && cols.amount < 0) {
    return { ok: false, errors: [{ path: "(file)", message: "The sheet needs Debit and Credit columns, or an Amount column with Dr/Cr." }] };
  }

  const errors: { path: string; message: string }[] = [];
  const fail = (row: number, message: string) => errors.length < MAX_ERRORS && errors.push({ path: `Row ${row}`, message });
  const vouchers: Voucher[] = [];
  let current: Voucher | null = null;

  for (let i = at + 1; i < table.rows.length; i++) {
    const cells = table.rows[i];
    if (!cells.some((x) => x.trim())) continue;
    const row = i + 1;
    const dateText = cell(cells, cols.date);
    const type = cell(cells, cols.type);
    const number = cell(cells, cols.number);
    const ledger = cell(cells, cols.ledger).replace(/\s+/g, " ");
    const narration = cell(cells, cols.narration).replace(/\s+/g, " ");

    // Amount on this row, debit positive.
    let debit = new Decimal(0);
    let credit = new Decimal(0);
    let hasAmount = false;
    const drText = cell(cells, cols.debit);
    const crText = cell(cells, cols.credit);
    const amountText = cell(cells, cols.amount);
    if (drText || crText) {
      const dr = drText ? parseAmount(drText) : null;
      const cr = crText ? parseAmount(crText) : null;
      if ((drText && !dr) || (crText && !cr)) {
        fail(row, `“${drText && !dr ? drText : crText}” isn't an amount.`);
        continue;
      }
      const net = dec(dr?.value ?? 0).minus(dec(cr?.value ?? 0));
      if (net.gt(0)) debit = net;
      else credit = net.neg();
      hasAmount = !net.isZero();
    } else if (amountText) {
      const a = parseAmount(amountText);
      if (!a) {
        fail(row, `“${amountText}” isn't an amount.`);
        continue;
      }
      const sideText = cell(cells, cols.side).toUpperCase().replace(/\.$/, "");
      const side = /^(DR|DEBIT|D)$/.test(sideText) ? "DR" : /^(CR|CREDIT|C)$/.test(sideText) ? "CR" : sideText ? null : a.side;
      if (side === null) {
        fail(row, `Dr/Cr “${cell(cells, cols.side)}” should be Dr or Cr.`);
        continue;
      }
      const value = dec(a.value);
      const debitSide = side ? side === "DR" : value.gt(0);
      if (debitSide) debit = value.abs();
      else credit = value.abs();
      hasAmount = !value.isZero();
    }

    if (!ledger) {
      // A narration on a line of its own belongs to the voucher above.
      if (!hasAmount && narration && current) {
        current.narration ||= narration;
        continue;
      }
      if (!hasAmount) continue;
      fail(row, "The ledger is blank.");
      continue;
    }
    if (!hasAmount) {
      fail(row, `There's no amount for ${ledger}.`);
      continue;
    }
    if (ledger.length > 64) {
      fail(row, `The ledger name “${ledger.slice(0, 40)}…” is longer than 64 characters.`);
      continue;
    }

    let date: string | null = null;
    if (dateText) {
      date = statementDate(dateText);
      if (!date) {
        fail(row, `“${dateText}” isn't a date. Use day-month-year, such as 01-04-2026.`);
        continue;
      }
    }
    const startsNew =
      !current ||
      (date !== null &&
        (date !== current.date ||
          (number ? number !== current.number || (type !== "" && type !== current.type) : Boolean(current.number) || balanced(current))));
    if (startsNew) {
      if (!date) {
        fail(row, "The first line of a voucher needs a date.");
        continue;
      }
      current = { row, date, type, number, narration, lines: [] };
      vouchers.push(current);
    }
    current!.lines.push({ ledger, debit, credit });
    if (narration && !current!.narration) current!.narration = narration;
  }

  if (errors.length) return { ok: false, errors };
  if (!vouchers.length) return { ok: false, errors: [{ path: "(file)", message: "There are no vouchers under the column headings." }] };

  const now = new Date().toISOString();
  const place = `${source.fileName}${table.sheet ? ` (${table.sheet})` : ""}`;
  const transactions: CanonicalTransaction[] = vouchers.map((v) => {
    const t = totals(v);
    const lines = v.lines.map((l) => ({ accountCode: l.ledger, accountName: l.ledger, debit: money2(l.debit), credit: money2(l.credit), description: null }));
    // Without a voucher number, the voucher's content names it, so the same file uploaded twice is caught.
    const id = v.number
      ? `${v.type ? `${v.type}/` : ""}${v.number}`
      : `XL-${v.date}-${createHash("sha256").update(JSON.stringify([v.type, v.narration, lines])).digest("hex").slice(0, 10)}`;
    return {
      transactionId: id.slice(0, 64),
      transactionDate: v.date,
      type: canonicalTypeFor(v.type),
      description: (v.narration || [v.type || "Voucher", v.number].filter(Boolean).join(" ")).slice(0, 500),
      amount: money2(Decimal.max(t.dr, t.cr)),
      currency: source.workspace.currency,
      category: null,
      paymentMethod: v.type ? v.type.slice(0, 60) : null,
      reference: v.number ? v.number.slice(0, 120) : null,
      notes: `Imported from ${place}, row ${v.row}`.slice(0, 2000),
      counterparty: null,
      isAdjustment: false,
      status: "posted",
      journalLines: lines,
      audit: { createdBy: { userId: source.actor.id, name: source.actor.name }, createdAt: now, source: "import" },
    };
  });

  const data: CanonicalExport = {
    schemaVersion: "1.0",
    exportType: "accounting_transactions",
    workspace: { workspaceId: source.workspace.ref, workspaceName: source.workspace.name, workspaceCode: source.workspace.code, currency: source.workspace.currency },
    transactions,
  };
  return { ok: true, data };
}
