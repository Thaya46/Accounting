/**
 * Ledger, stock item and opening bill import from a spreadsheet (.xlsx or .csv), as Tally's
 * "Import masters" does. The Tally import (tally/) uses the same checks. The preview checks every row; the import then creates the
 * new rows that passed, with their opening balances and opening stock, in one
 * database transaction. Ledgers and items that already exist (same name) are left
 * as they are, and rows with problems are skipped.
 */
import type { AccountType, Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { ApiError, badRequest, conflict, forbidden } from "@/lib/errors";
import { addDays, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import { states } from "@/lib/accounting/gst-india";
import { ensureTallyGroups } from "@/lib/accounting/tally-groups";
import { isDebitNormal } from "@/lib/accounting/journal";
import { writeOpeningBalance } from "@/lib/accounting/opening";
import { defaultGodown } from "@/lib/accounting/stock-lines";
import { stockLedger } from "@/lib/accounting/stock";
import { keepsBills, openingRows, type OpeningBill } from "@/lib/accounting/opening-bills";
import { statementDate } from "@/lib/accounting/statement-parse";
import { HSN_RE, UQC } from "@/lib/accounting/invoice-math";
import type { ServiceCtx } from "@/lib/accounting/transactions";
import { accountCreateSchema } from "@/lib/workspace-admin/accounts";
import { ACCOUNT_CODE_RE, BANK_DETAIL_SUBTYPES, SUBTYPES_BY_TYPE, subtypeLabel } from "@/lib/workspace-admin/constants";
import { cell, findColumns, headerKey, parseAmount, parseQuantity, readTable, SpreadsheetError, type ColumnSpec, type Table } from "./table";

export const MASTER_KINDS = ["ledgers", "items", "bills"] as const;
export type MasterKind = (typeof MASTER_KINDS)[number];
export const MAX_MASTER_ROWS = 2000;

export type MasterRow = {
  /** Row number in the sheet, as Excel shows it. */
  row: number;
  name: string;
  /** Ledger group, or stock group for items. */
  group: string;
  detail: string;
  opening: string | null;
  status: "new" | "exists" | "error";
  messages: string[];
};

export type MasterPreview = {
  kind: MasterKind;
  fileName: string;
  sheet: string | null;
  openingDate: string;
  /** Stock items share one opening date; once set, imports use it. */
  openingDateFixed: boolean;
  notes: string[];
  rows: MasterRow[];
  counts: Record<MasterRow["status"], number>;
};

export type MasterImportResult = { kind: MasterKind; created: number; openings: number; skipped: number; errors: number; openingDate: string; notes: string[] };

export type MasterInput = { fileName: string; bytes: Uint8Array; openingDate: string };
type Input = MasterInput;
export type Planned<D> = MasterRow & { data?: D };
/** One row to import, by column key; blank when the file has nothing for it. */
export type SourceRow = {
  row: number;
  get: (key: string) => string;
  /** From Tally: things left out of the row that don't stop it, shown beside it. An income ledger's opening balance joins them. */
  notes?: string[];
  /** Stock items: opening stock in several godowns, instead of the one in the row's columns. */
  stock?: { godown: string; quantity: string; value: string }[];
};
/** A ledger group in the file that isn't in the workspace yet. */
export type NewGroup = { name: string; parent: string | null; nature: AccountType };

export function requireMasters(ctx: ServiceCtx) {
  if (!ctx.permissions.has("DATA_IMPORT")) throw forbidden("Missing permission: DATA_IMPORT");
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Importing ledgers and stock items needs permission to manage accounts.");
}

function tableOf(fileName: string, bytes: Uint8Array, prefer: RegExp): Table {
  try {
    return readTable(fileName, bytes, prefer);
  } catch (e) {
    if (e instanceof SpreadsheetError) throw badRequest(e.message);
    throw e;
  }
}

const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const missingColumns = (missing: string[]) =>
  `Couldn't find the ${list(missing.map((m) => `“${m}”`))} column${missing.length === 1 ? "" : "s"}. Download the template to see the headings BIZACC reads.`;

export function openingDateOf(ctx: ServiceCtx, raw: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw badRequest("Choose the opening date.");
  const date = isoDate(parseISODate(raw));
  if (date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The opening date can't be in the future.");
  return date;
}

export const closedThrough = (ctx: ServiceCtx) => (ctx.workspace.settings?.closedThrough ? isoDate(ctx.workspace.settings.closedThrough) : null);

function bodyRows(table: Table, at: number) {
  const out: { row: number; cells: string[] }[] = [];
  for (let i = at + 1; i < table.rows.length; i++) {
    if (!table.rows[i].some((x) => x.trim())) continue;
    out.push({ row: i + 1, cells: table.rows[i] });
  }
  return out;
}

/** The sheet's rows under its headings. */
function sheetRows<K extends string>(input: Input, spec: Record<K, ColumnSpec>, prefer: RegExp, what: string) {
  const table = tableOf(input.fileName, input.bytes, prefer);
  const found = findColumns(table.rows, spec);
  if ("missing" in found) throw badRequest(missingColumns(found.missing));
  const { at, cols } = found;
  const body = bodyRows(table, at);
  if (body.length > MAX_MASTER_ROWS) throw badRequest(`A file can have at most ${MAX_MASTER_ROWS.toLocaleString("en-IN")} ${what}. Split it into smaller files.`);
  return { sheet: table.sheet, rows: body.map(({ row, cells }): SourceRow => ({ row, get: (key) => cell(cells, cols[key as K]) })) };
}

export const counts = (rows: MasterRow[]) => ({
  new: rows.filter((r) => r.status === "new").length,
  exists: rows.filter((r) => r.status === "exists").length,
  error: rows.filter((r) => r.status === "error").length,
});

export const publicRow = <D,>({ data: _data, ...row }: Planned<D>): MasterRow => row;

// ───────────────────────────── Ledgers ─────────────────────────────

export const LEDGER_COLUMNS = {
  name: { label: "Name", aliases: ["Ledger", "Ledger name", "Account name", "Account", "Particulars"], required: true },
  group: { label: "Group", aliases: ["Under", "Parent", "Parent group", "Ledger group", "Account group"], required: true },
  code: { label: "Code", aliases: ["Ledger code", "Account code", "Alias"] },
  opening: { label: "Opening balance", aliases: ["Opening", "Opening bal", "Opening amount", "Op balance", "Op bal"] },
  side: { label: "Dr/Cr", aliases: ["Dr Cr", "Balance type", "Side", "Opening Dr/Cr"] },
  openingDr: { label: "Opening Dr", aliases: ["Opening debit", "Debit", "Dr"] },
  openingCr: { label: "Opening Cr", aliases: ["Opening credit", "Credit", "Cr"] },
  gstin: { label: "GSTIN", aliases: ["GSTIN/UIN", "GST no", "GST number"] },
  pan: { label: "PAN", aliases: ["PAN no", "IT PAN", "Income tax no"] },
  state: { label: "State", aliases: ["State name", "Place of supply"] },
  address: { label: "Address", aliases: ["Address 1", "Billing address", "Mailing address"] },
  email: { label: "Email", aliases: ["Email id", "E-mail", "Mail"] },
  phone: { label: "Phone", aliases: ["Mobile", "Mobile no", "Phone no", "Contact no", "Contact"] },
  creditDays: { label: "Credit days", aliases: ["Credit period", "Payment terms", "Due days", "Default credit period"] },
  creditLimit: { label: "Credit limit", aliases: ["Limit"] },
  interest: { label: "Interest rate %", aliases: ["Interest rate", "Interest", "Interest %"] },
  bank: { label: "Bank name", aliases: ["Bank"] },
  notes: { label: "Notes", aliases: ["Description", "Remarks", "Narration"] },
} satisfies Record<string, ColumnSpec>;

const LEDGER_SHEET = /ledger|account|master/i;
const ITEM_SHEET = /item|stock|product|inventory/i;
const BILL_SHEET = /bill|outstanding|invoice/i;

/** What a ledger under each standard group is, for reports and entry screens. */
const GROUP_ROLE: Record<string, { subtype: string; party?: "DEBTOR" | "CREDITOR" }> = {
  "Sundry Debtors": { subtype: "RECEIVABLE", party: "DEBTOR" },
  "Sundry Creditors": { subtype: "PAYABLE", party: "CREDITOR" },
  "Bank Accounts": { subtype: "BANK" },
  "Cash-in-Hand": { subtype: "CASH" },
  "Bank OD A/c": { subtype: "LOAN" },
  "Secured Loans": { subtype: "LOAN" },
  "Unsecured Loans": { subtype: "LOAN" },
  "Loans (Liability)": { subtype: "LOAN" },
  "Duties & Taxes": { subtype: "TAX" },
  Provisions: { subtype: "CURRENT_LIABILITY" },
  "Current Liabilities": { subtype: "CURRENT_LIABILITY" },
  "Suspense A/c": { subtype: "OTHER_LIABILITY" },
  "Branch / Divisions": { subtype: "OTHER_LIABILITY" },
  "Fixed Assets": { subtype: "FIXED_ASSET" },
  Investments: { subtype: "OTHER_ASSET" },
  "Misc. Expenses (ASSET)": { subtype: "OTHER_ASSET" },
  "Deposits (Asset)": { subtype: "CURRENT_ASSET" },
  "Loans & Advances (Asset)": { subtype: "CURRENT_ASSET" },
  "Current Assets": { subtype: "CURRENT_ASSET" },
  "Capital Account": { subtype: "CAPITAL" },
  "Reserves & Surplus": { subtype: "CAPITAL" },
  "Sales Accounts": { subtype: "OPERATING_INCOME" },
  "Direct Incomes": { subtype: "OPERATING_INCOME" },
  "Indirect Incomes": { subtype: "OTHER_INCOME" },
  "Purchase Accounts": { subtype: "COST_OF_SALES" },
  "Direct Expenses": { subtype: "COST_OF_SALES" },
  "Indirect Expenses": { subtype: "OPERATING_EXPENSE" },
};

const DEFAULT_SUBTYPE: Record<AccountType, string> = { ASSET: "CURRENT_ASSET", LIABILITY: "CURRENT_LIABILITY", EQUITY: "CAPITAL", INCOME: "OTHER_INCOME", EXPENSE: "OPERATING_EXPENSE" };
const TYPE_LABEL: Record<AccountType, string> = { ASSET: "Asset", LIABILITY: "Liability", EQUITY: "Equity", INCOME: "Income", EXPENSE: "Expense" };

/** Other names people (and Tally) use for the standard groups. Keys are headerKey()s. */
const GROUP_ALIASES: Record<string, string> = {
  debtors: "Sundry Debtors", sundrydebtor: "Sundry Debtors", customers: "Sundry Debtors", customer: "Sundry Debtors",
  creditors: "Sundry Creditors", sundrycreditor: "Sundry Creditors", suppliers: "Sundry Creditors", supplier: "Sundry Creditors", vendors: "Sundry Creditors",
  bank: "Bank Accounts", banks: "Bank Accounts", bankaccount: "Bank Accounts",
  cash: "Cash-in-Hand", cashinhand: "Cash-in-Hand",
  capital: "Capital Account", capitalaccounts: "Capital Account",
  sales: "Sales Accounts", salesaccount: "Sales Accounts",
  purchase: "Purchase Accounts", purchases: "Purchase Accounts", purchaseaccount: "Purchase Accounts",
  directexpense: "Direct Expenses", expensesdirect: "Direct Expenses", indirectexpense: "Indirect Expenses", expensesindirect: "Indirect Expenses",
  directincome: "Direct Incomes", incomedirect: "Direct Incomes", indirectincome: "Indirect Incomes", incomeindirect: "Indirect Incomes",
  dutiestaxes: "Duties & Taxes", taxes: "Duties & Taxes", dutiesandtax: "Duties & Taxes",
  bankoccac: "Bank OD A/c", bankod: "Bank OD A/c", bankoverdraft: "Bank OD A/c", bankodaccount: "Bank OD A/c",
  loans: "Loans (Liability)", loan: "Loans (Liability)", securedloan: "Secured Loans", unsecuredloan: "Unsecured Loans",
  loansandadvances: "Loans & Advances (Asset)", deposits: "Deposits (Asset)", deposit: "Deposits (Asset)",
  fixedasset: "Fixed Assets", currentasset: "Current Assets", currentliability: "Current Liabilities",
  provision: "Provisions", reserves: "Reserves & Surplus", investment: "Investments",
  suspense: "Suspense A/c", suspenseaccount: "Suspense A/c", miscexpenses: "Misc. Expenses (ASSET)",
  stockinhand: "Stock-in-Hand", closingstock: "Stock-in-Hand",
};

export function stateCode(raw: string): string | null | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^\d{1,2}$/.test(s)) {
    const c = s.padStart(2, "0");
    return states[c] ? c : null;
  }
  const lead = /^(\d{2})\s*[-–:]/.exec(s)?.[1];
  if (lead && states[lead]) return lead;
  const k = headerKey(s);
  for (const [code, name] of Object.entries(states)) if (headerKey(name) === k) return code;
  return null;
}

function sideOf(raw: string): "DR" | "CR" | null | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^(dr|debit|d)\.?$/i.test(s)) return "DR";
  if (/^(cr|credit|c)\.?$/i.test(s)) return "CR";
  return null;
}

/** A ledger code made from its name, unique in the workspace and the file. */
export function codeFor(name: string, used: Set<string>) {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "") || "LEDGER";
  let code = base;
  for (let n = 2; used.has(code); n++) code = `${base}-${n}`;
  used.add(code);
  return code;
}

/** The workspace's name for a group people write in another way. */
export const groupAlias = (text: string): string | undefined => GROUP_ALIASES[headerKey(text)];

export type LedgerData = { account: Omit<Prisma.AccountCreateManyInput, "workspaceId">; natural: string };

export async function planLedgers(ctx: ServiceCtx, body: SourceRow[], date: string, newGroups: NewGroup[] = []) {
  const ws = ctx.workspace.id;
  await ensureTallyGroups(ws);
  const [known, accounts] = await Promise.all([
    prisma.accountGroup.findMany({ where: { workspaceId: ws }, select: { id: true, name: true, nature: true, parentGroupId: true } }),
    prisma.account.findMany({ where: { workspaceId: ws }, select: { name: true, code: true } }),
  ]);
  const closed = closedThrough(ctx);
  // Groups still to be made stand in under a made-up id.
  const groups = [...known, ...newGroups.filter((g) => !known.some((k) => headerKey(k.name) === headerKey(g.name))).map((g) => ({ id: `new:${headerKey(g.name)}`, name: g.name, nature: g.nature, parentGroupId: g.parent }))];
  for (const g of groups) if (g.id.startsWith("new:") && g.parentGroupId) g.parentGroupId = groups.find((x) => headerKey(x.name) === headerKey(g.parentGroupId!))?.id ?? null;
  const groupByKey = new Map(groups.map((g) => [headerKey(g.name), g]));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const resolveGroup = (text: string) => groupByKey.get(headerKey(text)) ?? groupByKey.get(headerKey(GROUP_ALIASES[headerKey(text)] ?? ""));
  const chain = (g: (typeof groups)[number]) => {
    const names: string[] = [];
    for (let x: (typeof groups)[number] | undefined = g, n = 0; x && n < 12; x = x.parentGroupId ? groupById.get(x.parentGroupId) : undefined, n++) names.push(x.name);
    return names;
  };
  const existingByName = new Map(accounts.map((a) => [a.name.toLowerCase(), a]));
  const existingByCode = new Map(accounts.map((a) => [a.code.toUpperCase(), a]));
  // Codes typed in the file are kept free, so a made-up code never takes one.
  const reserved = new Set([...existingByCode.keys(), ...body.map((r) => r.get("code").toUpperCase()).filter(Boolean)]);
  const seenName = new Map<string, number>();
  const seenCode = new Map<string, number>();

  const out: Planned<LedgerData>[] = [];
  for (const { row, get, notes } of body) {
    const messages: string[] = [];
    const name = get("name").replace(/\s+/g, " ");
    const groupText = get("group");
    const base: Planned<LedgerData> = { row, name: name || "(no name)", group: groupText, detail: "", opening: null, status: "error", messages };
    if (!name) {
      messages.push("The name is blank.");
      out.push(base);
      continue;
    }
    const key = name.toLowerCase();
    const earlier = seenName.get(key);
    if (earlier) {
      messages.push(`Same name as row ${earlier}.`);
      out.push(base);
      continue;
    }
    seenName.set(key, row);
    const existing = existingByName.get(key);
    if (existing) {
      out.push({ ...base, status: "exists", detail: existing.code, messages: ["Already in your ledgers, so it's left as it is."] });
      continue;
    }

    const group = groupText ? resolveGroup(groupText) : undefined;
    let type: AccountType = "ASSET";
    let subtype = DEFAULT_SUBTYPE.ASSET;
    let party: "DEBTOR" | "CREDITOR" | null = null;
    if (!groupText) messages.push("The group is blank.");
    else if (!group) messages.push(`There's no group called “${groupText}”. Use one of yours, such as Sundry Debtors, Bank Accounts or Indirect Expenses.`);
    else {
      base.group = group.name;
      const names = chain(group);
      if (names.includes("Stock-in-Hand")) messages.push("Stock-in-Hand comes from your stock items. Import stock items with their opening stock instead.");
      type = group.nature;
      const role = names.map((n) => GROUP_ROLE[n]).find(Boolean);
      subtype = role && SUBTYPES_BY_TYPE[type].includes(role.subtype) ? role.subtype : DEFAULT_SUBTYPE[type];
      party = role?.party ?? null;
    }

    let code = get("code").toUpperCase().replace(/\s+/g, "-");
    if (code) {
      if (code.length > 30 || !ACCOUNT_CODE_RE.test(code)) messages.push(`Code “${code}”: use up to 30 letters, digits and single dashes.`);
      else if (existingByCode.has(code)) messages.push(`Code ${code} is already used by ${existingByCode.get(code)!.name}.`);
      else if (seenCode.has(code)) messages.push(`Code ${code} is also on row ${seenCode.get(code)}.`);
      if (!seenCode.has(code)) seenCode.set(code, row);
    } else code = codeFor(name, reserved);

    // Opening balance: separate Dr and Cr columns, or one amount with a Dr/Cr column or suffix.
    let natural = new Decimal(0);
    const drText = get("openingDr");
    const crText = get("openingCr");
    const opText = get("opening");
    const sideText = get("side");
    if (drText || crText) {
      const dr = drText ? parseAmount(drText) : { value: "0", side: null };
      const cr = crText ? parseAmount(crText) : { value: "0", side: null };
      if (!dr || !cr) messages.push(`The opening amount “${!dr ? drText : crText}” isn't a number.`);
      else {
        const debitNet = dec(dr.value).abs().minus(dec(cr.value).abs());
        natural = isDebitNormal(type) ? debitNet : debitNet.neg();
      }
    } else if (opText) {
      const a = parseAmount(opText);
      const side = sideOf(sideText);
      if (!a) messages.push(`The opening balance “${opText}” isn't a number.`);
      else if (side === null) messages.push(`Dr/Cr “${sideText}” should be Dr or Cr.`);
      else {
        const s = side ?? a.side;
        if (s) {
          const debitNet = s === "DR" ? dec(a.value).abs() : dec(a.value).abs().neg();
          natural = isDebitNormal(type) ? debitNet : debitNet.neg();
        } else natural = dec(a.value);
      }
    }
    if (!natural.isZero()) {
      if ((type === "INCOME" || type === "EXPENSE") && notes) {
        notes.push(`Its opening balance (${money2(natural.abs())}) is left out: income and expense ledgers start at zero here.`);
        natural = new Decimal(0);
      } else if (type === "INCOME" || type === "EXPENSE") messages.push("Income and expense ledgers don't carry opening balances. Leave the opening balance blank.");
      else if (closed && date <= closed) messages.push(`The books are closed through ${formatDate(closed)}, so an opening balance dated ${formatDate(date)} can't be added. Choose a later opening date.`);
    }

    const state = stateCode(get("state"));
    if (state === null) messages.push(`“${get("state")}” isn't a state or union territory of India.`);
    const parsed = accountCreateSchema.safeParse({
      code: /^[A-Z0-9-]{1,30}$/.test(code) ? code : "X",
      name,
      type,
      subtype,
      description: get("notes") || null,
      bankName: get("bank") || null,
      gstin: get("gstin").replace(/\s+/g, "") || null,
      pan: get("pan").replace(/\s+/g, "") || null,
      state: state ?? null,
      address: get("address") || null,
      email: get("email") || null,
      phone: get("phone") || null,
      interestRate: get("interest").replace(/%$/, "").trim() || null,
      creditDays: get("creditDays").replace(/\s*days?$/i, "") || null,
      creditLimit: parseAmount(get("creditLimit"))?.value ?? (get("creditLimit") || null),
      isActive: true,
    });
    if (!parsed.success) for (const issue of parsed.error.issues) if (issue.path[0] !== "code" && !messages.includes(issue.message)) messages.push(issue.message);

    const debitNet = isDebitNormal(type) ? natural : natural.neg();
    base.detail = `${TYPE_LABEL[type]} · ${subtypeLabel(subtype)} · ${code}`;
    base.opening = natural.isZero() ? null : `${money2(debitNet.abs())} ${debitNet.gt(0) ? "Dr" : "Cr"}`;
    if (messages.length || !parsed.success) {
      out.push(base);
      continue;
    }
    if (notes) messages.push(...notes);
    const v = parsed.data;
    const bank = v.subtype && BANK_DETAIL_SUBTYPES.includes(v.subtype);
    out.push({
      ...base,
      status: "new",
      data: {
        natural: money2(natural),
        account: {
          code, name: v.name, type, subtype, description: v.description ?? null,
          bankName: bank ? (v.bankName ?? null) : null, gstin: v.gstin, pan: v.pan,
          state: v.gstin ? v.gstin.slice(0, 2) : v.state, address: v.address ?? null, email: v.email, phone: v.phone,
          interestRate: v.interestRate, creditDays: v.creditDays ?? null, creditLimit: v.creditLimit ?? null, isActive: true, groupId: group!.id, partyType: party,
        },
      },
    });
  }
  return out;
}

/** Opening balance entries for new ledgers, the same as setting each one by hand. */
async function postOpenings(tx: Tx, ctx: ServiceCtx, accounts: { id: string; name: string; type: AccountType; openingBalance: Prisma.Decimal }[], date: string) {
  const ws = ctx.workspace.id;
  const equity = await tx.account.findFirst({ where: { workspaceId: ws, subtype: "OPENING_EQUITY" } });
  if (!equity) throw badRequest("This workspace has no Opening Balance Equity account.");
  const count = accounts.length;
  const [block] = await tx.$queryRaw<{ n: number }[]>`
    UPDATE workspace_settings SET "nextJournalNumber" = "nextJournalNumber" + ${count}::int WHERE "workspaceId" = ${ws} RETURNING ("nextJournalNumber" - ${count}::int)::int AS n`;
  if (!block) throw new Error("Workspace settings missing");
  const day = parseISODate(date);
  const entries = await tx.journalEntry.createManyAndReturn({
    data: accounts.map((a, i) => {
      const abs = money2(dec(a.openingBalance).abs());
      return {
        workspaceId: ws, number: block.n + i, date: day, type: "OPENING" as const, description: `Opening balance: ${a.name}`, reference: `OPENING:${a.id}`,
        totalDebit: abs, totalCredit: abs, postedById: ctx.actor.id, postedByName: ctx.actor.name,
      };
    }),
    select: { id: true, reference: true },
  });
  const entryOf = new Map(entries.map((e) => [e.reference, e.id]));
  await tx.journalLine.createMany({
    data: accounts.flatMap((a) => {
      const value = dec(a.openingBalance);
      const abs = money2(value.abs());
      const journalEntryId = entryOf.get(`OPENING:${a.id}`)!;
      const own = { workspaceId: ws, journalEntryId, accountId: a.id, description: "Opening balance" };
      const other = { workspaceId: ws, journalEntryId, accountId: equity.id, description: `Opening balance: ${a.name}` };
      // Debit the ledger when the balance is on its natural (debit) side.
      return isDebitNormal(a.type) === value.gt(0)
        ? [{ ...own, lineNo: 1, debit: abs, credit: "0.00" }, { ...other, lineNo: 2, debit: "0.00", credit: abs }]
        : [{ ...other, lineNo: 1, debit: abs, credit: "0.00" }, { ...own, lineNo: 2, debit: "0.00", credit: abs }];
    }),
  });
}

/** Creates the ledgers that passed the checks, with their opening balances. */
export async function createLedgers(tx: Tx, ctx: ServiceCtx, todo: Planned<LedgerData>[], date: string, fileName: string) {
  const ws = ctx.workspace.id;
  const clash = await tx.account.findFirst({
    where: { workspaceId: ws, OR: [{ code: { in: todo.map((r) => r.data!.account.code) } }, { name: { in: todo.map((r) => r.data!.account.name), mode: "insensitive" } }] },
    select: { name: true },
  });
  if (clash) throw conflict(`${clash.name} was added after the preview. Upload the file again.`);
  const created = await tx.account.createManyAndReturn({
    data: todo.map((r) => ({ ...r.data!.account, workspaceId: ws, openingBalance: r.data!.natural, openingBalanceDate: dec(r.data!.natural).isZero() ? null : parseISODate(date) })),
    select: { id: true, code: true, name: true, type: true, openingBalance: true },
  });
  const withOpening = created.filter((a) => !dec(a.openingBalance).isZero());
  if (withOpening.length) await postOpenings(tx, ctx, withOpening, date);
  await audit(tx, {
    workspaceId: ws, actor: ctx.actor, entityType: "IMPORT", action: "LEDGERS_IMPORTED",
    after: { fileName, openingDate: date, count: created.length, ledgers: created.slice(0, 500).map((a) => ({ id: a.id, code: a.code, name: a.name, openingBalance: money2(a.openingBalance) })) },
    ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
  });
  return { created, openings: withOpening.length };
}

async function importLedgers(ctx: ServiceCtx, input: Input): Promise<MasterImportResult> {
  const date = openingDateOf(ctx, input.openingDate);
  const rows = await planLedgers(ctx, sheetRows(input, LEDGER_COLUMNS, LEDGER_SHEET, "ledgers").rows, date);
  const todo = rows.filter((r) => r.status === "new" && r.data);
  if (!todo.length) throw badRequest("There are no new ledgers to import in this file.");
  const { created, openings } = await prisma.$transaction((tx) => createLedgers(tx, ctx, todo, date, input.fileName), { maxWait: 10_000, timeout: 120_000 });
  const c = counts(rows);
  return { kind: "ledgers", created: created.length, openings, skipped: c.exists, errors: c.error, openingDate: date, notes: [] };
}

// ───────────────────────────── Stock items ─────────────────────────────

export const ITEM_COLUMNS = {
  name: { label: "Name", aliases: ["Item", "Item name", "Stock item", "Product", "Product name", "Description of goods"], required: true },
  code: { label: "Item code", aliases: ["Code", "SKU", "Part no", "Part number", "Alias"] },
  barcode: { label: "Barcode", aliases: ["Bar code", "EAN", "UPC", "GTIN"] },
  group: { label: "Stock group", aliases: ["Group", "Category", "Under"] },
  unit: { label: "Unit", aliases: ["UOM", "Units", "UQC", "Unit of measure"], required: true },
  hsn: { label: "HSN/SAC", aliases: ["HSN", "HSN code", "SAC", "HSN SAC code"] },
  gst: { label: "GST rate %", aliases: ["GST rate", "GST", "GST %", "Tax rate", "IGST rate", "Rate of tax"] },
  sales: { label: "Sales rate", aliases: ["Selling price", "Sale rate", "Sale price", "MRP", "Price"] },
  purchase: { label: "Purchase rate", aliases: ["Cost price", "Cost", "Purchase price"] },
  reorder: { label: "Reorder level", aliases: ["Reorder", "Minimum stock", "Min stock", "Reorder qty"] },
  valuation: { label: "Valuation", aliases: ["Valuation method", "Costing method"] },
  openingQty: { label: "Opening quantity", aliases: ["Opening qty", "Opening stock", "Op qty", "Quantity", "Qty"] },
  openingRate: { label: "Opening rate", aliases: ["Op rate", "Rate"] },
  openingValue: { label: "Opening value", aliases: ["Op value", "Value", "Amount"] },
  godown: { label: "Godown", aliases: ["Location", "Warehouse", "Store"] },
} satisfies Record<string, ColumnSpec>;

/** Unit names people type, mapped to GST unit codes. Keys are headerKey()s. */
const UNIT_ALIASES: Record<string, string> = {
  no: "NOS", nos: "NOS", number: "NOS", numbers: "NOS", num: "NOS", pc: "PCS", pcs: "PCS", piece: "PCS", pieces: "PCS",
  unit: "UNT", units: "UNT", unt: "UNT", set: "SET", sets: "SET", pair: "PRS", pairs: "PRS", prs: "PRS",
  doz: "DOZ", dozen: "DOZ", dozens: "DOZ", box: "BOX", boxes: "BOX", pack: "PAC", packs: "PAC", pac: "PAC", pkt: "PAC", packet: "PAC", packets: "PAC",
  bag: "BAG", bags: "BAG", bdl: "BDL", bundle: "BDL", bundles: "BDL", btl: "BTL", bottle: "BTL", bottles: "BTL", can: "CAN", cans: "CAN",
  ctn: "CTN", carton: "CTN", cartons: "CTN", rol: "ROL", roll: "ROL", rolls: "ROL",
  kg: "KGS", kgs: "KGS", kilo: "KGS", kilogram: "KGS", kilograms: "KGS", g: "GMS", gm: "GMS", gms: "GMS", gram: "GMS", grams: "GMS", gramme: "GMS", grammes: "GMS",
  qtl: "QTL", quintal: "QTL", quintals: "QTL", ton: "TON", tons: "TON", tonne: "TON", tonnes: "TON", mt: "TON",
  l: "LTR", lt: "LTR", ltr: "LTR", ltrs: "LTR", litre: "LTR", litres: "LTR", liter: "LTR", liters: "LTR",
  ml: "MLT", mlt: "MLT", millilitre: "MLT", milliliter: "MLT", kl: "KLR", klr: "KLR", kilolitre: "KLR",
  m: "MTR", mtr: "MTR", mtrs: "MTR", meter: "MTR", meters: "MTR", metre: "MTR", metres: "MTR", km: "KME", kme: "KME", kilometre: "KME", kilometer: "KME",
  sqf: "SQF", sqft: "SQF", squarefeet: "SQF", squarefoot: "SQF", sqm: "SQM", sqmtr: "SQM", squaremeter: "SQM", squaremeters: "SQM", squaremetre: "SQM",
  oth: "OTH", other: "OTH", others: "OTH",
};

export function unitOf(raw: string): string | null {
  const k = headerKey(raw);
  const upper = raw.trim().toUpperCase();
  if (UQC[upper]) return upper;
  return UNIT_ALIASES[k] ?? null;
}

/** GST rate as a percentage; a cell formatted as % gives 0.18 for 18%. */
export function gstRateOf(raw: string): string | null {
  const s = raw.trim().replace(/%$/, "").trim();
  if (!s) return "0";
  let n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n > 0 && n < 1 && n !== 0.25) n = Number((n * 100).toFixed(2));
  const out = String(Number(n.toFixed(2)));
  return /^\d{1,2}(\.\d{1,2})?$/.test(out) ? out : null;
}

function valuationOf(raw: string): "AVERAGE" | "FIFO" | null {
  const k = headerKey(raw);
  if (!k || ["average", "avg", "avgcost", "averagecost", "weightedaverage", "weightedaveragecost"].includes(k)) return "AVERAGE";
  if (["fifo", "firstinfirstout"].includes(k)) return "FIFO";
  return null;
}

export type ItemData = {
  item: { name: string; sku: string | null; barcode: string | null; unit: string; hsnCode: string | null; gstRate: string; salesRate: string | null; purchaseRate: string | null; reorderLevel: string | null; valuation: string };
  group: string | null;
  openings: { godown: string | null; quantity: string; value: string }[];
};

export async function planItems(ctx: ServiceCtx, body: SourceRow[], date: string) {
  const ws = ctx.workspace.id;
  const [items, groups, godowns] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId: ws }, select: { name: true, sku: true, barcode: true } }),
    prisma.stockGroup.findMany({ where: { workspaceId: ws }, select: { name: true } }),
    prisma.godown.findMany({ where: { workspaceId: ws }, select: { name: true, isActive: true } }),
  ]);
  const closed = closedThrough(ctx);
  const itemByName = new Map(items.map((i) => [i.name.toLowerCase(), i]));
  const itemBySku = new Map(items.filter((i) => i.sku).map((i) => [i.sku!.toLowerCase(), i]));
  const itemByBarcode = new Map(items.filter((i) => i.barcode).map((i) => [i.barcode!, i]));
  const seenBarcode = new Map<string, number>();
  const groupNames = new Map(groups.map((g) => [g.name.toLowerCase(), g.name]));
  const godownByName = new Map(godowns.map((g) => [g.name.toLowerCase(), g]));
  const newGroups = new Map<string, string>();
  const newGodowns = new Map<string, string>();
  const seenName = new Map<string, number>();
  const seenSku = new Map<string, number>();

  const out: Planned<ItemData>[] = [];
  for (const { row, get, notes: left, stock } of body) {
    const messages: string[] = [];
    const name = get("name").replace(/\s+/g, " ");
    const groupText = get("group").replace(/\s+/g, " ");
    const base: Planned<ItemData> = { row, name: name || "(no name)", group: groupText, detail: "", opening: null, status: "error", messages };
    if (!name) {
      messages.push("The name is blank.");
      out.push(base);
      continue;
    }
    if (name.length > 120) messages.push("The name is longer than 120 characters.");
    const key = name.toLowerCase();
    const earlier = seenName.get(key);
    if (earlier) {
      messages.push(`Same item as row ${earlier}. Put each item on one row; add stock in other godowns from the item's page.`);
      out.push(base);
      continue;
    }
    seenName.set(key, row);
    if (itemByName.has(key)) {
      out.push({ ...base, status: "exists", messages: ["Already in your stock items, so it's left as it is."] });
      continue;
    }

    const sku = get("code") || null;
    if (sku) {
      if (sku.length > 40) messages.push("The item code is longer than 40 characters.");
      else if (itemBySku.has(sku.toLowerCase())) messages.push(`Item code ${sku} is already used by ${itemBySku.get(sku.toLowerCase())!.name}.`);
      else if (seenSku.has(sku.toLowerCase())) messages.push(`Item code ${sku} is also on row ${seenSku.get(sku.toLowerCase())}.`);
      if (!seenSku.has(sku.toLowerCase())) seenSku.set(sku.toLowerCase(), row);
    }
    const barcode = get("barcode").replace(/\s+/g, "") || null;
    if (barcode) {
      if (barcode.length > 40 || !/^[\x21-\x7E]+$/.test(barcode)) messages.push("The barcode should be up to 40 letters or digits.");
      else if (itemByBarcode.has(barcode)) messages.push(`Barcode ${barcode} is already on ${itemByBarcode.get(barcode)!.name}.`);
      else if (seenBarcode.has(barcode)) messages.push(`Barcode ${barcode} is also on row ${seenBarcode.get(barcode)}.`);
      if (!seenBarcode.has(barcode)) seenBarcode.set(barcode, row);
    }
    const unitText = get("unit");
    const unit = unitText ? unitOf(unitText) : null;
    if (!unitText) messages.push("The unit is blank.");
    else if (!unit) messages.push(`“${unitText}” isn't a GST unit. Use one such as NOS, PCS, KGS, LTR, MTR or BOX.`);

    let hsn = get("hsn").replace(/[\s.]/g, "") || null;
    // Excel drops the leading zero of chapters 01–09 when the cell is a number.
    if (hsn && /^\d{3}$|^\d{5}$|^\d{7}$/.test(hsn)) hsn = `0${hsn}`;
    if (hsn && !HSN_RE.test(hsn)) messages.push(`HSN/SAC “${get("hsn")}” should be 4, 6 or 8 digits.`);
    const gstText = get("gst");
    const gstRate = gstRateOf(gstText);
    if (gstRate === null) messages.push(`GST rate “${gstText}” should be a percentage such as 5, 12 or 18.`);
    const money = (text: string, label: string) => {
      if (!text) return null;
      const a = parseAmount(text);
      if (!a || dec(a.value).lt(0) || a.value.replace("-", "").split(".")[0].length > 13) {
        messages.push(`${label} “${text}” isn't an amount.`);
        return null;
      }
      return a.value;
    };
    const salesRate = money(get("sales"), "Sales rate");
    const purchaseRate = money(get("purchase"), "Purchase rate");
    const reorderText = get("reorder");
    const reorderLevel = reorderText ? parseQuantity(reorderText) : null;
    if (reorderText && reorderLevel === null) messages.push(`Reorder level “${reorderText}” isn't a quantity.`);
    const valuation = valuationOf(get("valuation"));
    if (!valuation) messages.push(`Valuation “${get("valuation")}” should be Average or FIFO.`);

    let group: string | null = null;
    if (groupText) {
      if (groupText.length > 80) messages.push("The stock group name is longer than 80 characters.");
      group = groupNames.get(groupText.toLowerCase()) ?? newGroups.get(groupText.toLowerCase()) ?? groupText;
      if (!groupNames.has(groupText.toLowerCase())) newGroups.set(groupText.toLowerCase(), group);
    }

    // Opening stock: quantity with a rate, or with a total value.
    let opening: ItemData["openings"][number] | null = null;
    const qtyText = get("openingQty");
    const rateText = get("openingRate");
    const valueText = get("openingValue");
    const godownText = get("godown").replace(/\s+/g, " ");
    const qty = qtyText ? parseQuantity(qtyText) : null;
    if (qtyText && qty === null) messages.push(`Opening quantity “${qtyText}” isn't a quantity.`);
    if (qty && dec(qty).gt(0)) {
      const rate = rateText ? parseAmount(rateText) : null;
      const total = valueText ? parseAmount(valueText) : null;
      if (rateText && (!rate || dec(rate.value).lt(0))) messages.push(`Opening rate “${rateText}” isn't an amount.`);
      else if (valueText && (!total || dec(total.value).lt(0))) messages.push(`Opening value “${valueText}” isn't an amount.`);
      else {
        const value = rate ? money2(dec(qty).times(rate.value)) : total ? money2(dec(total.value)) : "0.00";
        if (dec(value).isZero()) messages.push("Give the opening stock a rate or a value.");
        opening = { godown: null, quantity: dec(qty).toFixed(3), value };
        if (closed && date <= closed) messages.push(`The books are closed through ${formatDate(closed)}, so opening stock dated ${formatDate(date)} can't be added.`);
      }
      if (godownText) {
        const g = godownByName.get(godownText.toLowerCase());
        if (g && !g.isActive) messages.push(`Godown ${g.name} is inactive.`);
        if (godownText.length > 80) messages.push("The godown name is longer than 80 characters.");
        if (opening) opening.godown = g?.name ?? newGodowns.get(godownText.toLowerCase()) ?? godownText;
        if (!g) newGodowns.set(godownText.toLowerCase(), opening?.godown ?? godownText);
      }
    } else if ((rateText || valueText) && !qtyText) messages.push("Opening rate or value is given without an opening quantity.");

    const openings: ItemData["openings"] = opening ? [opening] : [];
    for (const s of stock ?? []) {
      const at = s.godown.replace(/\s+/g, " ").trim();
      const g = at ? godownByName.get(at.toLowerCase()) : null;
      if (!dec(s.quantity).gt(0)) messages.push(`Its opening stock is ${s.quantity}. BIZACC can't open with less than nothing: correct it in the old books, or bring the item in without it.`);
      if (closed && date <= closed) messages.push(`The books are closed through ${formatDate(closed)}, so opening stock dated ${formatDate(date)} can't be added.`);
      if (at.length > 80) messages.push("The godown name is longer than 80 characters.");
      if (at && !g && !newGodowns.has(at.toLowerCase())) newGodowns.set(at.toLowerCase(), at);
      openings.push({ godown: at ? (g?.name ?? newGodowns.get(at.toLowerCase())!) : null, quantity: dec(s.quantity).toFixed(3), value: money2(s.value) });
    }

    base.group = group ?? "";
    base.detail = [unit ?? unitText, `GST ${gstRate ?? gstText}%`, hsn ? `HSN ${hsn}` : null, sku].filter(Boolean).join(" · ");
    base.opening = openings.length
      ? `${Number(openings.reduce((s, o) => s.plus(o.quantity), new Decimal(0)))} ${unit ?? ""} = ${money2(openings.reduce((s, o) => s.plus(o.value), new Decimal(0)))}${openings.length > 1 ? ` in ${openings.length} godowns` : openings[0].godown ? ` in ${openings[0].godown}` : ""}`
      : null;
    if (messages.length || !unit || gstRate === null || !valuation) {
      out.push(base);
      continue;
    }
    if (left) messages.push(...left);
    out.push({
      ...base,
      status: "new",
      data: { item: { name, sku, barcode, unit, hsnCode: hsn, gstRate, salesRate, purchaseRate, reorderLevel, valuation }, group, openings },
    });
  }
  const used = out.filter((r) => r.status === "new");
  const notes: string[] = [];
  const groupsUsed = [...new Set(used.map((r) => r.data!.group).filter((g): g is string => Boolean(g && !groupNames.has(g.toLowerCase()))))];
  const godownsUsed = [...new Set(used.flatMap((r) => r.data!.openings.map((o) => o.godown)).filter((g): g is string => Boolean(g && !godownByName.has(g.toLowerCase()))))];
  if (groupsUsed.length) notes.push(`New stock group${groupsUsed.length === 1 ? "" : "s"} will be added: ${list(groupsUsed)}.`);
  if (godownsUsed.length) notes.push(`New godown${godownsUsed.length === 1 ? "" : "s"} will be added: ${list(godownsUsed)}.`);
  return { rows: out, notes };
}

async function importItems(ctx: ServiceCtx, input: Input): Promise<MasterImportResult> {
  const fixed = ctx.workspace.settings?.stockOpeningDate ? isoDate(ctx.workspace.settings.stockOpeningDate) : null;
  const date = fixed ?? openingDateOf(ctx, input.openingDate);
  const { rows, notes } = await planItems(ctx, sheetRows(input, ITEM_COLUMNS, ITEM_SHEET, "stock items").rows, date);
  const todo = rows.filter((r) => r.status === "new" && r.data);
  if (!todo.length) throw badRequest("There are no new stock items to import in this file.");
  const done = await prisma.$transaction((tx) => createItems(tx, ctx, todo, { date, fixed, fileName: input.fileName }), { maxWait: 10_000, timeout: 120_000 });
  const c = counts(rows);
  return { kind: "items", created: done.created, openings: done.openings, skipped: c.exists, errors: c.error, openingDate: date, notes };
}

/** Creates the stock items that passed the checks, with their stock groups, godowns and opening stock. */
export async function createItems(tx: Tx, ctx: ServiceCtx, todo: Planned<ItemData>[], opts: { date: string; fixed: string | null; fileName: string }) {
  const { date, fixed } = opts;
  const ws = ctx.workspace.id;
  const [settings] = await tx.$queryRaw<{ stockOpeningDate: Date | null }[]>`
    SELECT "stockOpeningDate" FROM workspace_settings WHERE "workspaceId" = ${ws} FOR UPDATE`;
  if ((settings?.stockOpeningDate ? isoDate(settings.stockOpeningDate) : null) !== fixed) throw conflict("The opening stock date changed after the preview. Upload the file again.");
  const skus = todo.map((r) => r.data!.item.sku).filter((s): s is string => Boolean(s));
  const barcodes = todo.map((r) => r.data!.item.barcode).filter((s): s is string => Boolean(s));
  const clash = await tx.stockItem.findFirst({
    where: { workspaceId: ws, OR: [{ name: { in: todo.map((r) => r.data!.item.name), mode: "insensitive" } }, ...(skus.length ? [{ sku: { in: skus } }] : []), ...(barcodes.length ? [{ barcode: { in: barcodes } }] : [])] },
    select: { name: true },
  });
  if (clash) throw conflict(`${clash.name} was added after the preview. Upload the file again.`);

  // Stock groups and godowns named in the file, made if missing.
  const groupWanted = [...new Map(todo.filter((r) => r.data!.group).map((r) => [r.data!.group!.toLowerCase(), r.data!.group!])).values()];
  const groups = groupWanted.length ? await tx.stockGroup.findMany({ where: { workspaceId: ws, name: { in: groupWanted, mode: "insensitive" } }, select: { id: true, name: true } }) : [];
  const groupId = new Map(groups.map((g) => [g.name.toLowerCase(), g.id]));
  const missingGroups = groupWanted.filter((g) => !groupId.has(g.toLowerCase()));
  if (missingGroups.length) for (const g of await tx.stockGroup.createManyAndReturn({ data: missingGroups.map((name) => ({ workspaceId: ws, name })), select: { id: true, name: true } })) groupId.set(g.name.toLowerCase(), g.id);

  const fallback = await defaultGodown(tx, ws);
  const godownWanted = [...new Map(todo.flatMap((r) => r.data!.openings.filter((o) => o.godown).map((o) => [o.godown!.toLowerCase(), o.godown!] as const))).values()];
  const godowns = godownWanted.length ? await tx.godown.findMany({ where: { workspaceId: ws, name: { in: godownWanted, mode: "insensitive" } }, select: { id: true, name: true } }) : [];
  const godownId = new Map(godowns.map((g) => [g.name.toLowerCase(), g.id]));
  const missingGodowns = godownWanted.filter((g) => !godownId.has(g.toLowerCase()));
  if (missingGodowns.length) for (const g of await tx.godown.createManyAndReturn({ data: missingGodowns.map((name) => ({ workspaceId: ws, name })), select: { id: true, name: true } })) godownId.set(g.name.toLowerCase(), g.id);

  const created = await tx.stockItem.createManyAndReturn({
    data: todo.map((r) => ({ ...r.data!.item, workspaceId: ws, groupId: r.data!.group ? groupId.get(r.data!.group.toLowerCase())! : null, isActive: true })),
    select: { id: true, name: true },
  });
  const idOf = new Map(created.map((i) => [i.name.toLowerCase(), i.id]));
  const openings = todo.flatMap((r) => {
    // Stock without a godown is in the main one, which the file may also name.
    const at = new Map<string, { quantity: Decimal; value: Decimal }>();
    for (const o of r.data!.openings) {
      const id = o.godown ? godownId.get(o.godown.toLowerCase())! : fallback.id;
      const was = at.get(id);
      at.set(id, { quantity: dec(o.quantity).plus(was?.quantity ?? 0), value: dec(o.value).plus(was?.value ?? 0) });
    }
    return [...at].map(([id, o]) => ({ workspaceId: ws, itemId: idOf.get(r.data!.item.name.toLowerCase())!, godownId: id, quantity: o.quantity.toFixed(3), value: money2(o.value) }));
  });
  if (openings.length) {
    await tx.stockOpening.createMany({ data: openings });
    if (!fixed) await tx.workspaceSettings.update({ where: { workspaceId: ws }, data: { stockOpeningDate: parseISODate(date) } });
    // The Stock-in-hand ledger carries the total, against Opening Balance Equity.
    const total = await tx.stockOpening.aggregate({ where: { workspaceId: ws }, _sum: { value: true } });
    const ledger = await stockLedger(tx, ctx);
    const sum = money2(dec(total._sum.value));
    if (!dec(ledger.openingBalance).eq(sum) || (ledger.openingBalanceDate ? isoDate(ledger.openingBalanceDate) : null) !== date) await writeOpeningBalance(tx, ctx, ledger, sum, date);
  }
  await audit(tx, {
    workspaceId: ws, actor: ctx.actor, entityType: "IMPORT", action: "STOCK_ITEMS_IMPORTED",
    after: { fileName: opts.fileName, openingDate: date, count: created.length, newGroups: missingGroups, newGodowns: missingGodowns, items: created.slice(0, 500) },
    ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
  });
  return { created: created.length, openings: todo.filter((r) => r.data!.openings.length).length };
}

// ───────────────────────────── Opening bills ─────────────────────────────

export const BILL_COLUMNS = {
  party: { label: "Party", aliases: ["Party name", "Customer", "Supplier", "Customer or supplier", "Ledger", "Ledger name", "Party's name"], required: true },
  ref: { label: "Bill number", aliases: ["Bill no", "Bill ref", "Ref no", "Ref. No.", "Reference", "Invoice no", "Invoice number"], required: true },
  date: { label: "Bill date", aliases: ["Date", "Invoice date", "Ref date"], required: true },
  due: { label: "Due date", aliases: ["Due on", "Due"] },
  amount: { label: "Pending amount", aliases: ["Amount", "Pending", "Balance", "Outstanding", "Amount due", "Opening amount"], required: true },
} satisfies Record<string, ColumnSpec>;

type BillData = { accountId: string; bill: OpeningBill };

/** Customers' and suppliers' unpaid bills when the books start here. */
async function planBills(ctx: ServiceCtx, body: SourceRow[], date: string) {
  const ws = ctx.workspace.id;
  const accounts = (await prisma.account.findMany({ where: { workspaceId: ws, isActive: true } })).filter(keepsBills);
  const byName = new Map(accounts.map((a) => [a.name.toLowerCase(), a]));
  const byCode = new Map(accounts.map((a) => [a.code.toLowerCase(), a]));
  const taken = await prisma.billAllocation.findMany({
    where: { workspaceId: ws, type: "NEW_REF", OR: [{ transactionId: null }, { transaction: { status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] } } }] },
    select: { accountId: true, refNo: true, transactionId: true },
  });
  const known = new Map(taken.map((b) => [`${b.accountId}|${b.refNo.toLowerCase()}`, b.transactionId === null]));
  const seen = new Map<string, number>();
  const out: Planned<BillData>[] = [];
  const without = new Map<string, string>();
  for (const { row, get } of body) {
    const messages: string[] = [];
    const party = get("party").replace(/\s+/g, " ");
    const ref = get("ref");
    const base: Planned<BillData> = { row, name: ref || "(no number)", group: party, detail: "", opening: null, status: "error", messages };
    const account = byName.get(party.toLowerCase()) ?? byCode.get(party.toLowerCase());
    if (!party) messages.push("The customer or supplier is blank.");
    else if (!account) messages.push(`There's no customer or supplier called “${party}”. Import the ledgers first.`);
    else if (account.currency && account.currency !== ctx.workspace.defaultCurrency) messages.push(`${account.name} is kept in ${account.currency}: opening bills are in ${ctx.workspace.defaultCurrency} only.`);
    if (!ref) messages.push("The bill number is blank.");
    else if (ref.length > 100) messages.push("The bill number is longer than 100 characters.");
    const day = statementDate(get("date"));
    if (!day) messages.push(get("date") ? `Bill date “${get("date")}” isn't a date. Use day-month-year, such as 15-03-2026.` : "The bill date is blank.");
    // Where the opening balance is already set, its own date is the one that counts.
    const from = account?.openingBalanceDate && !dec(account.openingBalance).isZero() ? isoDate(account.openingBalanceDate) : date;
    if (day && day > from) messages.push(`It's dated ${formatDate(day)}, after the opening date (${formatDate(from)}). Enter it as an invoice or bill instead.`);
    const due = get("due") ? statementDate(get("due")) : (day && account?.creditDays ? addDays(day, account.creditDays) : day);
    if (get("due") && !due) messages.push(`Due date “${get("due")}” isn't a date.`);
    else if (due && day && due < day) messages.push("The due date is before the bill date.");
    const a = parseAmount(get("amount"));
    const value = a ? dec(a.value).abs() : null;
    if (!a || !value!.gt(0)) messages.push(get("amount") ? `Amount “${get("amount")}” isn't an amount.` : "The amount is blank.");
    else if (a.side && account && a.side !== (account.type === "ASSET" ? "DR" : "CR")) messages.push(`It's a ${a.side === "DR" ? "debit" : "credit"}: an advance isn't a bill. It is already part of the opening balance, on account.`);
    base.detail = [day ? formatDate(day) : "", due ? `due ${formatDate(due)}` : ""].filter(Boolean).join(", ");
    base.opening = value ? money2(value) : null;
    if (account && ref) {
      base.group = account.name;
      const key = `${account.id}|${ref.toLowerCase()}`;
      const earlier = seen.get(key);
      if (earlier) messages.push(`Same party and bill number as row ${earlier}.`);
      else seen.set(key, row);
      if (known.has(key) && !messages.length) {
        out.push({ ...base, status: "exists", messages: [known.get(key) ? "Already one of the opening bills, so it's left as it is." : "Already an invoice or bill in the books, so it's left out."] });
        continue;
      }
    }
    if (messages.length || !account || !day || !due || !value) {
      out.push(base);
      continue;
    }
    if (dec(account.openingBalance).isZero()) without.set(account.id, account.name);
    out.push({ ...base, status: "new", data: { accountId: account.id, bill: { ref, date: day, due, amount: money2(value) } } });
  }
  const notes = without.size
    ? [`${without.size === 1 ? `${[...without.values()][0]} has` : `${without.size} of these parties have`} no opening balance: it will be set to the total of ${without.size === 1 ? "its" : "their"} bills, as on ${formatDate(date)}. Other parties keep theirs.`]
    : [];
  return { rows: out, notes };
}

async function importBills(ctx: ServiceCtx, input: Input): Promise<MasterImportResult> {
  const date = openingDateOf(ctx, input.openingDate);
  const { rows } = await planBills(ctx, sheetRows(input, BILL_COLUMNS, BILL_SHEET, "bills").rows, date);
  const todo = rows.filter((r) => r.status === "new" && r.data);
  if (!todo.length) throw badRequest("There are no new opening bills to import in this file.");
  const ws = ctx.workspace.id;
  const byAccount = new Map<string, OpeningBill[]>();
  for (const r of todo) byAccount.set(r.data!.accountId, [...(byAccount.get(r.data!.accountId) ?? []), r.data!.bill]);
  const set = await prisma.$transaction(
    async (tx) => {
      const ids = [...byAccount.keys()].sort();
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
      const accounts = await tx.account.findMany({ where: { workspaceId: ws, id: { in: ids } } });
      const clash = await tx.billAllocation.findFirst({ where: { workspaceId: ws, type: "NEW_REF", OR: todo.map((r) => ({ accountId: r.data!.accountId, refNo: r.data!.bill.ref })) }, select: { refNo: true } });
      if (clash) throw conflict(`Bill ${clash.refNo} was added after the preview. Upload the file again.`);
      let balances = 0;
      for (const a of accounts) {
        const bills = byAccount.get(a.id)!;
        const own = !dec(a.openingBalance).isZero();
        await tx.billAllocation.createMany({ data: openingRows(ws, a.id, bills, own && a.openingBalanceDate ? isoDate(a.openingBalanceDate) : date) });
        if (own) continue;
        const total = await tx.billAllocation.aggregate({ where: { workspaceId: ws, accountId: a.id, transactionId: null }, _sum: { amount: true } });
        await writeOpeningBalance(tx, ctx, a, money2(dec(total._sum.amount)), date);
        balances++;
      }
      await audit(tx, {
        workspaceId: ws, actor: ctx.actor, entityType: "IMPORT", action: "OPENING_BILLS_IMPORTED",
        after: { fileName: input.fileName, openingDate: date, count: todo.length, bills: todo.slice(0, 500).map((r) => ({ party: r.group, ref: r.data!.bill.ref, amount: r.data!.bill.amount })) },
        ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
      });
      return balances;
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
  const c = counts(rows);
  return { kind: "bills", created: todo.length, openings: set, skipped: c.exists, errors: c.error, openingDate: date, notes: [] };
}

// ───────────────────────────── Entry points ─────────────────────────────

export async function previewMasters(ctx: ServiceCtx, kind: MasterKind, input: Input): Promise<MasterPreview> {
  requireMasters(ctx);
  const fixed = kind === "items" && ctx.workspace.settings?.stockOpeningDate ? isoDate(ctx.workspace.settings.stockOpeningDate) : null;
  const date = fixed ?? openingDateOf(ctx, input.openingDate);
  const source = kind === "ledgers" ? sheetRows(input, LEDGER_COLUMNS, LEDGER_SHEET, "ledgers") : kind === "items" ? sheetRows(input, ITEM_COLUMNS, ITEM_SHEET, "stock items") : sheetRows(input, BILL_COLUMNS, BILL_SHEET, "bills");
  const plan = kind === "ledgers" ? { rows: await planLedgers(ctx, source.rows, date), notes: [] as string[] } : kind === "items" ? await planItems(ctx, source.rows, date) : await planBills(ctx, source.rows, date);
  const rows = plan.rows.map((r) => publicRow<unknown>(r));
  if (!rows.length) throw badRequest("There are no rows under the column headings.");
  return { kind, fileName: input.fileName, sheet: source.sheet, openingDate: date, openingDateFixed: Boolean(fixed), notes: plan.notes, rows, counts: counts(rows) };
}

export async function importMasters(ctx: ServiceCtx, kind: MasterKind, input: Input): Promise<MasterImportResult> {
  requireMasters(ctx);
  try {
    return kind === "ledgers" ? await importLedgers(ctx, input) : kind === "items" ? await importItems(ctx, input) : await importBills(ctx, input);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const message = e instanceof Error ? e.message : "";
    if (/Posting period closed through/.test(message)) throw badRequest("The books are closed on the opening date. Choose a later opening date.");
    throw e;
  }
}
