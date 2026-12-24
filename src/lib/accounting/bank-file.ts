/**
 * The file a business uploads to its bank to pay many people (or suppliers) at once. Every bank wants its own columns, so a
 * layout is a list of columns with the headings, codes and date style of that bank. Two come built in; others
 * are copied from the bank's sample file. Pure functions, safe in the browser; salary-bank.ts writes the file itself, for salaries and for supplier-payments.ts.
 */
import { z } from "zod";
import { dec, money2, type DecimalLike } from "@/lib/money";

export const BANK_FIELDS = {
  SERIAL: "Serial number",
  MODE: "Payment type (NEFT, RTGS or same bank)",
  DEBIT_ACCOUNT: "Your account number",
  DEBIT_IFSC: "Your branch's IFSC",
  NAME: "Payee's name",
  ACCOUNT: "Payee's account number",
  IFSC: "Payee's IFSC",
  BANK: "Payee's bank",
  AMOUNT: "Amount",
  DATE: "Payment date",
  NARRATION: "Remarks",
  CODE: "Payee code (employee or ledger code)",
  EMAIL: "Payee's email",
  TEXT: "The same text on every row",
  BLANK: "Left blank",
} as const;
export type BankField = keyof typeof BANK_FIELDS;
export const DATE_STYLES = ["DD/MM/YYYY", "DD-MM-YYYY", "YYYY-MM-DD", "DDMMYYYY", "DD-MMM-YYYY"] as const;
export const SEPARATORS = { ",": "Comma", "|": "Vertical bar |", "~": "Tilde ~", "#": "Hash #", ";": "Semicolon", TAB: "Tab" } as const;

export const layoutSpec = z.object({
  format: z.enum(["csv", "txt", "xlsx"]),
  separator: z.enum([",", "|", "~", "#", ";", "TAB"]),
  headings: z.boolean(),
  dateStyle: z.enum(DATE_STYLES),
  /** What the bank calls each kind of payment. Without an RTGS code everything goes by NEFT. */
  neft: z.string().trim().max(12),
  rtgs: z.string().trim().max(12),
  same: z.string().trim().max(12),
  /** Leave the IFSC empty for accounts in the same bank. */
  blankSameIfsc: z.boolean(),
  nameMax: z.number().int().min(10).max(140),
  remarksMax: z.number().int().min(5).max(140),
  columns: z
    .array(z.object({ field: z.enum(Object.keys(BANK_FIELDS) as [BankField, ...BankField[]]), heading: z.string().trim().max(60), text: z.string().trim().max(60).optional().default("") }))
    .min(3)
    .max(40),
});
export type LayoutSpec = z.infer<typeof layoutSpec>;

const col = (field: BankField, heading: string) => ({ field, heading, text: "" });
export const BUILT_IN: { key: string; name: string; note: string; spec: LayoutSpec }[] = [
  {
    key: "general",
    name: "General NEFT list (CSV)",
    note: "Name, account, IFSC, amount and remarks: for banks that let you match the columns, or to paste into the bank's own sheet.",
    spec: {
      format: "csv", separator: ",", headings: true, dateStyle: "DD/MM/YYYY", neft: "NEFT", rtgs: "", same: "IFT", blankSameIfsc: false, nameMax: 100, remarksMax: 60,
      columns: [col("SERIAL", "Sr No"), col("MODE", "Payment Type"), col("NAME", "Beneficiary Name"), col("ACCOUNT", "Beneficiary Account Number"), col("IFSC", "IFSC"), col("AMOUNT", "Amount"), col("DATE", "Payment Date"), col("DEBIT_ACCOUNT", "Debit Account Number"), col("NARRATION", "Remarks")],
    },
  },
  {
    key: "icici",
    name: "ICICI Bank, ad-hoc payees (Excel)",
    note: "The columns in ICICI's own “PAB” document for corporate internet banking. Its sample sheet may word the headings differently: compare before the first upload.",
    spec: {
      format: "xlsx", separator: ",", headings: true, dateStyle: "DD/MM/YYYY", neft: "NFT", rtgs: "", same: "WIB", blankSameIfsc: true, nameMax: 32, remarksMax: 21,
      columns: [col("AMOUNT", "Amount"), col("DEBIT_ACCOUNT", "Debit Account Number"), col("IFSC", "IFSC"), col("ACCOUNT", "Beneficiary Account Number"), col("NAME", "Beneficiary Name"), col("NARRATION", "Remarks for Client"), col("NARRATION", "Remarks for Beneficiary")],
    },
  },
];

export const ACCOUNT_RE = /^[A-Z0-9]{6,34}$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const cleanAccount = (v: string) => v.replace(/[\s-]/g, "").toUpperCase();
/** RTGS takes payments of ₹2 lakh and more. */
export const RTGS_FROM = 200000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dateIn(iso: string, style: LayoutSpec["dateStyle"]) {
  const [y, m, d] = iso.split("-");
  switch (style) {
    case "DD-MM-YYYY": return `${d}-${m}-${y}`;
    case "YYYY-MM-DD": return iso;
    case "DDMMYYYY": return `${d}${m}${y}`;
    case "DD-MMM-YYYY": return `${d}-${MONTHS[Number(m) - 1]}-${y}`;
    default: return `${d}/${m}/${y}`;
  }
}
/** Banks refuse names and remarks with special characters: accents are dropped, the rest become spaces. */
export const plainText = (v: string, max: number) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();

export type BankPayment = { code: string; name: string; account: string; ifsc: string; bank: string | null; amount: DecimalLike; email?: string | null; /** Instead of the file's own remarks. */ remarks?: string };
export type BankFileInput = { debitAccount: string; debitIfsc: string; date: string; remarks: string; payments: BankPayment[] };

export const sameBank = (a: string, b: string) => a.slice(0, 4) === b.slice(0, 4);

/** The rows of the file, headings first when the bank wants them. Account numbers stay text. */
export function bankRows(spec: LayoutSpec, f: BankFileInput): string[][] {
  const rows = f.payments.map((p, i) => {
    const same = sameBank(p.ifsc, f.debitIfsc);
    const mode = same && spec.same ? spec.same : spec.rtgs && dec(p.amount).gte(RTGS_FROM) ? spec.rtgs : spec.neft;
    return spec.columns.map((c) => {
      switch (c.field) {
        case "SERIAL": return String(i + 1);
        case "MODE": return mode;
        case "DEBIT_ACCOUNT": return f.debitAccount;
        case "DEBIT_IFSC": return f.debitIfsc;
        case "NAME": return plainText(p.name, spec.nameMax);
        case "ACCOUNT": return p.account;
        case "IFSC": return same && spec.blankSameIfsc ? "" : p.ifsc;
        case "BANK": return plainText(p.bank ?? "", 60);
        case "AMOUNT": return money2(p.amount);
        case "DATE": return dateIn(f.date, spec.dateStyle);
        case "NARRATION": return plainText(p.remarks ?? f.remarks, spec.remarksMax);
        case "CODE": return p.code;
        case "EMAIL": return p.email ?? "";
        case "TEXT": return c.text;
        default: return "";
      }
    });
  });
  return spec.headings ? [spec.columns.map((c) => c.heading), ...rows] : rows;
}

/** A text file (CSV or separated text). Separators inside a value become spaces: banks don't read quotes. */
export function bankText(spec: LayoutSpec, rows: string[][]) {
  const sep = spec.separator === "TAB" ? "\t" : spec.separator;
  return rows.map((r) => r.map((v) => v.split(sep).join(" ").replace(/[\r\n"]/g, " ")).join(sep)).join("\r\n") + "\r\n";
}
