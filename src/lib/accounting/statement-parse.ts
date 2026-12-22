/**
 * Reads a bank statement saved as CSV. Banks lay their exports out differently, so the header row
 * is found by its column names (date, narration, debit/credit or amount with Dr/Cr, balance), and
 * rows that aren't transactions (opening balance, totals, footers) are skipped.
 */
import { dec, money2 } from "@/lib/money";

export type StatementRow = { date: string; description: string; reference: string | null; amount: string; balance: string | null };
export type ParsedStatement = { rows: StatementRow[]; skipped: number; columns: string[] };

export class StatementError extends Error {}

const MAX_ROWS = 5000;

/** Splits CSV text into rows of cells, handling quoted cells with commas, quotes and line breaks. */
export function csvRows(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const delimiter = guessDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') (cell += '"'), i++;
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell.trim() || row.length) row.push(cell.trim()), rows.push(row);
  return rows;
}

function guessDelimiter(src: string) {
  const head = src.split(/\r?\n/).slice(0, 40).join("\n");
  const count = (c: string) => head.split(c).length - 1;
  const [best] = [",", ";", "\t", "|"].sort((a, b) => count(b) - count(a));
  return count(best) ? best : ",";
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

/** Day-first dates as Indian banks write them, or ISO. Returns YYYY-MM-DD or null. */
export function statementDate(raw: string): string | null {
  const s = raw.trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?$/i, "");
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[\s/-]([A-Za-z]{3,9})[\s/,-]+(\d{2}|\d{4})$/.exec(s))) {
    const mon = MONTHS[r[2].toLowerCase().slice(0, r[2].toLowerCase().startsWith("sept") ? 4 : 3)];
    if (!mon) return null;
    [d, m, y] = [Number(r[1]), mon, Number(r[3])];
  } else return null;
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 2000 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "1,23,456.50", "₹ 500", "(250.00)", "1,000.00 Cr". Returns a signed string, "0" for empty, null when unreadable. */
export function statementAmount(raw: string): { value: string; side: "CR" | "DR" | null } | null {
  let s = raw.trim();
  if (!s || s === "-") return { value: "0", side: null };
  let side: "CR" | "DR" | null = null;
  const suffix = /\s*\b(cr|dr)\.?$/i.exec(s);
  if (suffix) (side = suffix[1].toUpperCase() as "CR" | "DR"), (s = s.slice(0, suffix.index));
  let negative = false;
  if (/^\(.*\)$/.test(s)) (negative = true), (s = s.slice(1, -1));
  s = s.replace(/[₹$,\s]|INR|Rs\.?/gi, "");
  if (s.startsWith("-")) (negative = !negative), (s = s.slice(1));
  if (s.startsWith("+")) s = s.slice(1);
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const v = money2(s);
  return { value: negative && !dec(v).isZero() ? `-${v}` : v, side };
}

type Columns = { date: number; description: number; reference: number; debit: number; credit: number; amount: number; drcr: number; balance: number };

const norm = (h: string) => h.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").trim();

function findColumns(header: string[]): Columns | null {
  const h = header.map(norm);
  const find = (...tests: ((x: string) => boolean)[]) => {
    for (const t of tests) {
      const i = h.findIndex(t);
      if (i >= 0) return i;
    }
    return -1;
  };
  const date = find((x) => /^(txn|tran|transaction|posting|post) date$/.test(x), (x) => x === "date", (x) => /^value (date|dt)$/.test(x), (x) => /\bdate\b/.test(x) && !/value/.test(x));
  const description = find((x) => /narration|particulars|description|remarks|details/.test(x));
  const reference = find((x) => /\b(chq|cheque|check|ref|reference|utr)\b/.test(x) && !/date/.test(x));
  const debit = find((x) => /withdrawal|debit|^dr$|paid out|money out/.test(x) && !/date/.test(x));
  const credit = find((x) => /deposit|credit|^cr$|paid in|money in/.test(x) && !/date|card/.test(x));
  const balance = find((x) => /balance|^bal$/.test(x));
  const amount = find((x) => /^(transaction )?amount\b|^amt$/.test(x));
  const drcr = find((x) => /^(dr cr|cr dr|type|debit credit|transaction type|txn type)$/.test(x));
  if (date < 0 || description < 0) return null;
  if (!(debit >= 0 && credit >= 0) && amount < 0) return null;
  return { date, description, reference, debit, credit, amount, drcr, balance };
}

/** Reads a statement from CSV text, or from rows already read out of an Excel sheet. */
export function parseStatement(text: string | string[][]): ParsedStatement {
  const all = typeof text === "string" ? csvRows(text) : text;
  if (!all.length) throw new StatementError("The file is empty.");
  let headerAt = -1;
  let cols: Columns | null = null;
  for (let i = 0; i < Math.min(all.length, 40) && !cols; i++) {
    cols = findColumns(all[i]);
    if (cols) headerAt = i;
  }
  if (!cols) throw new StatementError("Couldn't find the column headings. The statement needs a date column, a narration or description column, and either debit and credit columns or an amount column.");
  const c = cols;
  const header = all[headerAt];
  const rows: StatementRow[] = [];
  let skipped = 0;
  for (const cells of all.slice(headerAt + 1)) {
    if (cells.every((x) => !x)) continue;
    const date = statementDate(cells[c.date] ?? "");
    const description = (cells[c.description] ?? "").replace(/\s+/g, " ").trim();
    if (!date) {
      skipped++;
      continue;
    }
    let amount: string | null = null;
    if (c.debit >= 0 && c.credit >= 0) {
      const dr = statementAmount(cells[c.debit] ?? "");
      const cr = statementAmount(cells[c.credit] ?? "");
      if (dr && cr) amount = money2(dec(cr.value).abs().minus(dec(dr.value).abs()));
    } else {
      const a = statementAmount(cells[c.amount] ?? "");
      const flag = c.drcr >= 0 ? (cells[c.drcr] ?? "").trim().toUpperCase() : "";
      const side = /^(CR|C|CREDIT|DEPOSIT)\.?$/.test(flag) ? "CR" : /^(DR|D|DEBIT|WITHDRAWAL)\.?$/.test(flag) ? "DR" : a?.side;
      if (a) amount = side === "CR" ? money2(dec(a.value).abs()) : side === "DR" ? money2(dec(a.value).abs().neg()) : a.value;
    }
    if (amount === null || dec(amount).isZero()) {
      skipped++;
      continue;
    }
    const bal = c.balance >= 0 ? statementAmount(cells[c.balance] ?? "") : null;
    const balance = bal && cells[c.balance]?.trim() ? (bal.side === "DR" ? money2(dec(bal.value).abs().neg()) : bal.value) : null;
    const ref = c.reference >= 0 ? (cells[c.reference] ?? "").trim().replace(/^'+/, "") : "";
    rows.push({ date, description: (description || "(no narration)").slice(0, 300), reference: ref && !/^0+$/.test(ref) ? ref.slice(0, 60) : null, amount, balance });
    if (rows.length > MAX_ROWS) throw new StatementError(`A statement can have at most ${MAX_ROWS.toLocaleString("en-IN")} rows. Split it into shorter periods.`);
  }
  if (!rows.length) throw new StatementError("No transactions were found under the column headings. Check the dates are in a day-month-year format.");
  const used = [c.date, c.description, c.reference, c.debit, c.credit, c.amount, c.drcr, c.balance].filter((i) => i >= 0).map((i) => header[i]);
  return { rows, skipped, columns: used };
}

/** Cheque numbers and references in a narration, for matching entries made with a cheque number. */
export function referenceTokens(...texts: (string | null | undefined)[]) {
  const out = new Set<string>();
  for (const t of texts) {
    for (const m of (t ?? "").matchAll(/\d{6,}/g)) out.add(m[0].replace(/^0+/, ""));
    for (const m of (t ?? "").matchAll(/\b(?:chq|cheque)\.?\s*(?:no\.?\s*)?[:#-]?\s*(\d{1,10})\b/gi)) out.add(m[1].replace(/^0+/, ""));
  }
  out.delete("");
  return out;
}
