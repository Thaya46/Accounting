/**
 * Reads an uploaded spreadsheet (.xlsx or .csv) into rows of text, and finds its column
 * headings. Shared by the ledger, stock item, voucher and bank statement imports.
 */
import { csvRows } from "@/lib/accounting/statement-parse";
import { isOleFile, isZip, readWorkbook, SpreadsheetError } from "./xlsx";

export { SpreadsheetError };

/** Uploads travel as base64 inside JSON; 3 MB keeps the request under Vercel's 4.5 MB body limit. */
export const MAX_SPREADSHEET_BYTES = 3 * 1024 * 1024;
export const SPREADSHEET_EXTENSIONS = /\.(xlsx|xlsm|csv|txt)$/i;

export type Table = { sheet: string | null; rows: string[][] };

export function decodeUpload(base64: string): Uint8Array {
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length) throw new SpreadsheetError("The file is empty.");
  if (bytes.length > MAX_SPREADSHEET_BYTES) throw new SpreadsheetError("The file is larger than 3 MB. Split it into smaller files.");
  return bytes;
}

/**
 * The rows of a CSV file, or of one sheet of a workbook: the first visible sheet whose
 * name matches `prefer`, else the first visible sheet with data.
 */
export function readTable(fileName: string, bytes: Uint8Array, prefer?: RegExp): Table {
  if (isZip(bytes) || isOleFile(bytes)) {
    const sheets = readWorkbook(bytes).filter((s) => !s.hidden);
    const withData = sheets.filter((s) => s.rows.some((r) => r.some(Boolean)));
    const pick = (prefer && withData.find((s) => prefer.test(s.name))) || withData[0];
    if (!pick) throw new SpreadsheetError("The workbook has no data.");
    return { sheet: pick.name, rows: pick.rows };
  }
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008]/.test(text.slice(0, 2000))) throw new SpreadsheetError("This isn't a CSV or Excel file.");
  // Many banks' ".xls" downloads are really an Excel 2003 XML sheet or an HTML table.
  const head = text.slice(0, 4000);
  if (/<Workbook\b[^>]*urn:schemas-microsoft-com:office:spreadsheet/i.test(head)) return { sheet: null, rows: xml2003Rows(text) };
  if (/<table\b/i.test(text) && /^\s*</.test(text)) return { sheet: null, rows: htmlRows(text) };
  if (/\.xls[xmb]?$/i.test(fileName)) throw new SpreadsheetError("This file can't be read as Excel. Open it in Excel and save it as .xlsx or CSV.");
  return { sheet: null, rows: csvRows(text) };
}

const HTML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ndash: "–", mdash: "—", rupee: "₹" };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (HTML_ENTITIES[e.toLowerCase()] ?? m),
  );
const plainText = (html: string) => decodeEntities(html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "")).replace(/[\s\u00a0]+/g, " ").trim();

/** Rows of every <table> in an HTML page. */
function htmlRows(html: string): string[][] {
  const body = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  return [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table>|$)/gi)].map((m) => [...m[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)].map((c) => plainText(c[1])));
}

/** Rows of the first sheet of an Excel 2003 XML ("XML Spreadsheet") file. */
function xml2003Rows(xml: string): string[][] {
  const sheet = /<(?:\w+:)?Worksheet\b[\s\S]*?<\/(?:\w+:)?Worksheet>/i.exec(xml)?.[0] ?? xml;
  const rows: string[][] = [];
  for (const r of sheet.matchAll(/<(?:\w+:)?Row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Row>)/gi)) {
    const index = Number(/\bss:Index\s*=\s*"(\d+)"/i.exec(r[1])?.[1] ?? 0);
    if (index > 0) while (rows.length < index - 1) rows.push([]);
    const cells: string[] = [];
    for (const c of (r[2] ?? "").matchAll(/<(?:\w+:)?Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Cell>)/gi)) {
      const at = Number(/\bss:Index\s*=\s*"(\d+)"/i.exec(c[1])?.[1] ?? 0);
      if (at > 0) while (cells.length < at - 1) cells.push("");
      const data = /<(?:\w+:)?Data\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Data>/i.exec(c[2] ?? "");
      const type = data ? /\bss:Type\s*=\s*"(\w+)"/i.exec(data[1])?.[1] : undefined;
      const value = data ? plainText(data[2]) : "";
      cells.push(type === "DateTime" ? value.slice(0, 10) : value);
    }
    rows.push(cells);
  }
  return rows;
}

export const headerKey = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");

export type ColumnSpec = { label: string; aliases: string[]; required?: boolean };
export type Columns<K extends string> = Record<K, number>;

/**
 * Finds the heading row in the first 30 rows: the first one that has every required
 * column. Headings match ignoring case, spaces, punctuation and a trailing "*".
 */
export function findColumns<K extends string>(rows: string[][], spec: Record<K, ColumnSpec>): { at: number; cols: Columns<K> } | { missing: string[] } {
  let bestMissing: string[] | null = null;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const index = new Map<string, number>();
    rows[i].forEach((cell, c) => {
      const k = headerKey(cell);
      if (k && !index.has(k)) index.set(k, c);
    });
    if (index.size < 2) continue;
    const cols = {} as Columns<K>;
    const missing: string[] = [];
    for (const key of Object.keys(spec) as K[]) {
      const s = spec[key];
      const at = [s.label, ...s.aliases].map(headerKey).map((a) => index.get(a)).find((x) => x !== undefined);
      cols[key] = at ?? -1;
      if (at === undefined && s.required) missing.push(s.label);
    }
    if (!missing.length) return { at: i, cols };
    if (!bestMissing || missing.length < bestMissing.length) bestMissing = missing;
  }
  return { missing: bestMissing ?? Object.values<ColumnSpec>(spec).filter((s) => s.required).map((s) => s.label) };
}

export const cell = (row: string[], at: number) => (at >= 0 ? (row[at] ?? "").trim() : "");

/**
 * A plain amount: digits with optional commas, currency sign, minus or brackets, and an
 * optional Dr/Cr after it. Returns the value to 2 decimals and the side, or null.
 */
export function parseAmount(raw: string): { value: string; side: "DR" | "CR" | null } | null {
  let s = raw.trim().replace(/[₹$,\s]|rs\.?|inr/gi, "");
  if (!s) return null;
  let side: "DR" | "CR" | null = null;
  const tail = /(dr|cr)\.?$/i.exec(s);
  if (tail) {
    side = tail[1].toUpperCase() as "DR" | "CR";
    s = s.slice(0, tail.index);
  }
  let negative = false;
  if (/^\(.*\)$/.test(s)) (negative = true), (s = s.slice(1, -1));
  if (s.startsWith("-")) (negative = !negative), (s = s.slice(1));
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  // Round half up to paise.
  let cents = BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2));
  if (frac.length > 2 && Number(frac[2]) >= 5) cents += 1n;
  const abs = `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
  return { value: negative && cents > 0n ? `-${abs}` : abs, side };
}

/** A quantity to 3 decimals (no sign), or null. */
export function parseQuantity(raw: string): string | null {
  const s = raw.trim().replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? String(Number(n.toFixed(3))) : null;
}
