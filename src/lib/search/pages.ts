import { WORKSPACE_NAV } from "@/components/shell/nav";
import { HELP, mayRead, type HelpReader } from "@/lib/help/topics";
import { formatDate } from "@/lib/dates";
import type { PermissionKey } from "@/lib/permissions";
import { stem, type SearchIntent } from "./intent";

/** Pages that answer a search by name ("trial balance", "sales register"), for people who may open them. */
type Page = { path: string; label: string; words?: string; anyOf?: PermissionKey[]; employee?: boolean; period?: (from: string, to: string) => string };

const dates = (from: string, to: string) => `?period=custom&from=${from}&to=${to}`;
const R: PermissionKey[] = ["REPORTS_VIEW"], STOCK: PermissionKey[] = ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"], V: PermissionKey[] = ["TRANSACTION_VIEW"], PAY: PermissionKey[] = ["PAYROLL_MANAGE"];
const MORE: Page[] = [
  { path: "/reports/sales-register", label: "Sales register", words: "turnover month", anyOf: R },
  { path: "/reports/sales-analysis", label: "Sales and profit", words: "margin item customer", anyOf: R },
  { path: "/reports/purchase-register", label: "Purchase register", words: "month", anyOf: R },
  { path: "/reports/profit-and-loss", label: "Profit & Loss", words: "income expense earnings net", anyOf: R, period: dates },
  { path: "/reports/balance-sheet", label: "Balance Sheet", words: "assets liabilities equity", anyOf: R },
  { path: "/reports/trial-balance", label: "Trial Balance", words: "debit credit", anyOf: R },
  { path: "/reports/cash-flow", label: "Cash Flow", words: "bank", anyOf: R, period: dates },
  { path: "/reports/general-ledger", label: "General Ledger", words: "statement account", anyOf: R, period: dates },
  { path: "/reports/journal", label: "Journal Register", words: "entries postings", anyOf: R, period: dates },
  { path: "/reports/tally-pl", label: "Trading and Profit & Loss (Tally)", words: "gross", anyOf: R },
  { path: "/reports/bills-receivable", label: "Bills receivable", words: "outstanding unpaid due overdue customers debtors collect ageing pending", anyOf: R },
  { path: "/reports/bills-payable", label: "Bills payable", words: "outstanding unpaid due overdue suppliers vendors creditors ageing pending", anyOf: R },
  { path: "/reports/gst", label: "GST summary", words: "tax input output", anyOf: R },
  { path: "/reports/ratios", label: "Ratio analysis", words: "working capital current quick", anyOf: R },
  { path: "/reports/schedule-iii", label: "Schedule III statements", words: "company balance sheet notes", anyOf: R },
  { path: "/reports/group", label: "Group reports", words: "consolidated businesses", anyOf: R },
  { path: "/reports/msme", label: "MSME payments", words: "micro small suppliers 43b", anyOf: R },
  { path: "/billing/notes", label: "Credit and debit notes", words: "sales purchase returns", anyOf: V },
  { path: "/billing/recurring", label: "Recurring invoices", anyOf: V },
  { path: "/billing/scan", label: "Bills to enter", words: "scan photo pdf", anyOf: ["TRANSACTION_CREATE"] },
  { path: "/pos/bills", label: "Point of sale bills", words: "pos counter sales", anyOf: V },
  { path: "/gst/payment", label: "Pay GST and file GSTR-3B", words: "challan return gstr", anyOf: V },
  { path: "/gst/2b", label: "GSTR-2B matching", words: "gstr itc", anyOf: ["REPORTS_VIEW", "TRANSACTION_VIEW"] },
  { path: "/gst/einvoice", label: "E-invoices", words: "irn einvoice", anyOf: V },
  { path: "/gst/ewaybill", label: "E-way bills", words: "eway transport vehicle", anyOf: V },
  { path: "/inventory/items", label: "Stock items", words: "products goods inventory", anyOf: STOCK },
  { path: "/inventory/journal", label: "Stock journals", words: "transfer adjustment", anyOf: STOCK },
  { path: "/inventory/counts", label: "Stock counts", words: "physical", anyOf: STOCK },
  { path: "/inventory/job-work", label: "Job work", words: "challan", anyOf: STOCK },
  { path: "/inventory/reorder", label: "Reorder status", words: "low stock", anyOf: R },
  { path: "/inventory/ageing", label: "Stock ageing", words: "slow", anyOf: R },
  { path: "/payroll/employees", label: "Employees", words: "staff salary", anyOf: PAY },
  { path: "/payroll/attendance", label: "Attendance and leave", words: "absent", anyOf: PAY },
  { path: "/tds/salary", label: "Salary TDS", words: "24q form 16", anyOf: PAY },
  { path: "/security", label: "Security & MFA", words: "password two-step verification" },
];
const NAV: Page[] = WORKSPACE_NAV.flatMap((s) => s.items).filter((i) => i.href !== "/help").map(({ href, label, anyOf, employee }) => ({
  path: href, label, anyOf, employee,
  words: [...HELP.filter((t) => t.paths[0] === href).map((t) => `${t.title} ${t.words ?? ""}`), href === "/billing" ? "sales purchase" : ""].join(" "),
}));

const wordsOf = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
export type PageLink = { path: string; label: string };

export function findPages(intent: SearchIntent, who: HelpReader, max = 5): PageLink[] {
  const terms = intent.terms.flatMap((t) => t.split(" ").map(stem));
  const opens = (p: Page) => mayRead({ anyOf: p.anyOf, employee: p.employee } as Parameters<typeof mayRead>[0], who);
  const link = (p: Page): PageLink => ({ label: p.label, path: p.path + (p.period && intent.from && intent.to ? p.period(intent.from, intent.to) : "") });
  const found: PageLink[] = [];
  const has = (p: string) => (Array.isArray(who.permissions) ? who.permissions.includes(p) : (who.permissions as ReadonlySet<string>).has(p));
  if (intent.from && intent.from === intent.to && has("TRANSACTION_VIEW")) found.push({ path: `/daybook?date=${intent.from}`, label: `Day Book, ${formatDate(intent.from)}` });
  if (!terms.length) return found;
  const scored = [...MORE, ...NAV].filter(opens).flatMap((p) => {
    const label = wordsOf(p.label), words = wordsOf(p.words ?? "");
    let score = 0;
    for (const t of terms) {
      const n = label.some((w) => w.startsWith(t)) ? 3 : words.some((w) => w.startsWith(t)) ? 1 : 0;
      if (!n) return [];
      score += n;
    }
    return [{ p, score: score / terms.length - label.length / 100 }];
  });
  return [...found, ...scored.sort((a, b) => b.score - a.score).map(({ p }) => link(p))].slice(0, max);
}

/** Help topics whose title has every word of the search. */
export function findHelp(intent: SearchIntent, who: HelpReader, max = 2) {
  const terms = intent.terms.flatMap((t) => t.split(" ").map(stem));
  if (!terms.length) return [];
  return HELP.filter((t) => mayRead(t, who)).filter((t) => {
    const words = wordsOf(`${t.title} ${t.words ?? ""}`);
    return terms.every((x) => words.some((w) => w.startsWith(x)));
  }).slice(0, max).map((t) => ({ id: t.id, title: t.title }));
}
