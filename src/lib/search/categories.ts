/** The groups search results are shown in, in the order they are listed when nothing else decides. */
export const CATEGORIES = {
  sales: { label: "Sales", tone: "blue" },
  purchases: { label: "Purchases", tone: "orange" },
  receipts: { label: "Income and receipts", tone: "teal" },
  payments: { label: "Expenses and payments", tone: "pink" },
  transfers: { label: "Transfers", tone: "violet" },
  notes: { label: "Credit and debit notes", tone: "amber" },
  journals: { label: "Journal entries", tone: "slate" },
  bills: { label: "Open bills", tone: "amber" },
  orders: { label: "Quotes, orders and delivery notes", tone: "violet" },
  recurring: { label: "Recurring invoices", tone: "blue" },
  customers: { label: "Customers", tone: "teal" },
  suppliers: { label: "Suppliers", tone: "orange" },
  ledgers: { label: "Ledgers and groups", tone: "violet" },
  categories: { label: "Categories", tone: "slate" },
  stock: { label: "Stock items", tone: "amber" },
  stockmoves: { label: "Stock movements", tone: "amber" },
  cheques: { label: "Cheques", tone: "teal" },
  supplierpayments: { label: "Supplier payments", tone: "pink" },
  claims: { label: "Expense claims", tone: "pink" },
  banking: { label: "Bank statements", tone: "blue" },
  tds: { label: "TDS and TCS", tone: "slate" },
  gst: { label: "GST", tone: "slate" },
  assets: { label: "Fixed assets", tone: "violet" },
  payroll: { label: "Payroll", tone: "teal" },
  projects: { label: "Projects, cost centres and budgets", tone: "violet" },
  collections: { label: "Reminders and interest", tone: "amber" },
  files: { label: "Attached files", tone: "slate" },
  people: { label: "Users and roles", tone: "slate" },
  data: { label: "Imports, exports and integrations", tone: "slate" },
  audit: { label: "Audit log", tone: "slate" },
} as const;
export type Category = keyof typeof CATEGORIES;
export const CATEGORY_KEYS = Object.keys(CATEGORIES) as Category[];
export const isCategory = (v: unknown): v is Category => typeof v === "string" && Object.hasOwn(CATEGORIES, v);

const NAMES: Record<string, string> = {
  PDC: "Post-dated", TO_REVIEW: "To review", SUBMITTED: "To review", UNMATCHED: "Not matched", OPEN: "Open",
};
/** "IN_HAND" → "In hand". */
export const statusText = (s: string) => NAMES[s] ?? (s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()).replaceAll("_", " ");
