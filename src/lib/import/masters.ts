/**
 * Ledger and stock item import from a spreadsheet (.xlsx or .csv), as Tally's
 * "Import masters" does. The preview checks every row; the import then creates the
 * new rows that passed, with their opening balances and opening stock, in one
 * database transaction. Ledgers and items that already exist (same name) are left
 * as they are, and rows with problems are skipped.
 */
import type { AccountType, Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { ApiError, badRequest, conflict, forbidden } from "@/lib/errors";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import { states } from "@/lib/accounting/gst-india";
import { ensureTallyGroups } from "@/lib/accounting/tally-groups";
import { isDebitNormal } from "@/lib/accounting/journal";
import { writeOpeningBalance } from "@/lib/accounting/opening";
import { defaultGodown } from "@/lib/accounting/stock-lines";
import { stockLedger } from "@/lib/accounting/stock";
import { HSN_RE, UQC } from "@/lib/accounting/invoice-math";
import type { ServiceCtx } from "@/lib/accounting/transactions";
import { accountCreateSchema } from "@/lib/workspace-admin/accounts";
import { ACCOUNT_CODE_RE, BANK_DETAIL_SUBTYPES, SUBTYPES_BY_TYPE, subtypeLabel } from "@/lib/workspace-admin/constants";
import { cell, findColumns, headerKey, parseAmount, parseQuantity, readTable, SpreadsheetError, type ColumnSpec, type Table } from "./table";

export const MASTER_KINDS = ["ledgers", "items"] as const;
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

type Input = { fileName: string; bytes: Uint8Array; openingDate: string };
type Planned<D> = MasterRow & { data?: D };

function requireMasters(ctx: ServiceCtx) {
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

function openingDateOf(ctx: ServiceCtx, raw: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw badRequest("Choose the opening date.");
  const date = isoDate(parseISODate(raw));
  if (date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The opening date can't be in the future.");
  return date;
}

const closedThrough = (ctx: ServiceCtx) => (ctx.workspace.settings?.closedThrough ? isoDate(ctx.workspace.settings.closedThrough) : null);

function bodyRows(table: Table, at: number) {
  const out: { row: number; cells: string[] }[] = [];
  for (let i = at + 1; i < table.rows.length; i++) {
    if (!table.rows[i].some((x) => x.trim())) continue;
    out.push({ row: i + 1, cells: table.rows[i] });
  }
  return out;
}

const counts = (rows: MasterRow[]) => ({
  new: rows.filter((r) => r.status === "new").length,
  exists: rows.filter((r) => r.status === "exists").length,
  error: rows.filter((r) => r.status === "error").length,
});

const publicRow = <D,>({ data: _data, ...row }: Planned<D>): MasterRow => row;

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
  interest: { label: "Interest rate %", aliases: ["Interest rate", "Interest", "Interest %"] },
  bank: { label: "Bank name", aliases: ["Bank"] },
  notes: { label: "Notes", aliases: ["Description", "Remarks", "Narration"] },
} satisfies Record<string, ColumnSpec>;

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

function stateCode(raw: string): string | null | undefined {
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
function codeFor(name: string, used: Set<string>) {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "") || "LEDGER";
  let code = base;
  for (let n = 2; used.has(code); n++) code = `${base}-${n}`;
  used.add(code);
  return code;
}

type LedgerData = { account: Omit<Prisma.AccountCreateManyInput, "workspaceId">; natural: string };

async function planLedgers(ctx: ServiceCtx, input: Input, date: string) {
  const ws = ctx.workspace.id;
  const table = tableOf(input.fileName, input.bytes, /ledger|account|master/i);
  const found = findColumns(table.rows, LEDGER_COLUMNS);
  if ("missing" in found) throw badRequest(missingColumns(found.missing));
  const { at, cols } = found;
  const body = bodyRows(table, at);
  if (body.length > MAX_MASTER_ROWS) throw badRequest(`A file can have at most ${MAX_MASTER_ROWS.toLocaleString("en-IN")} ledgers. Split it into smaller files.`);

  await ensureTallyGroups(ws);
  const [groups, accounts] = await Promise.all([
    prisma.accountGroup.findMany({ where: { workspaceId: ws }, select: { id: true, name: true, nature: true, parentGroupId: true } }),
    prisma.account.findMany({ where: { workspaceId: ws }, select: { name: true, code: true } }),
  ]);
  const closed = closedThrough(ctx);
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
  const reserved = new Set([...existingByCode.keys(), ...body.map((r) => cell(r.cells, cols.code).toUpperCase()).filter(Boolean)]);
  const seenName = new Map<string, number>();
  const seenCode = new Map<string, number>();

  const out: Planned<LedgerData>[] = [];
  for (const { row, cells } of body) {
    const messages: string[] = [];
    const name = cell(cells, cols.name).replace(/\s+/g, " ");
    const groupText = cell(cells, cols.group);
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

    let code = cell(cells, cols.code).toUpperCase().replace(/\s+/g, "-");
    if (code) {
      if (code.length > 30 || !ACCOUNT_CODE_RE.test(code)) messages.push(`Code “${code}”: use up to 30 letters, digits and single dashes.`);
      else if (existingByCode.has(code)) messages.push(`Code ${code} is already used by ${existingByCode.get(code)!.name}.`);
      else if (seenCode.has(code)) messages.push(`Code ${code} is also on row ${seenCode.get(code)}.`);
      if (!seenCode.has(code)) seenCode.set(code, row);
    } else code = codeFor(name, reserved);

    // Opening balance: separate Dr and Cr columns, or one amount with a Dr/Cr column or suffix.
    let natural = new Decimal(0);
    const drText = cell(cells, cols.openingDr);
    const crText = cell(cells, cols.openingCr);
    const opText = cell(cells, cols.opening);
    const sideText = cell(cells, cols.side);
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
      if (type === "INCOME" || type === "EXPENSE") messages.push("Income and expense ledgers don't carry opening balances. Leave the opening balance blank.");
      else if (closed && date <= closed) messages.push(`The books are closed through ${formatDate(closed)}, so an opening balance dated ${formatDate(date)} can't be added. Choose a later opening date.`);
    }

    const state = stateCode(cell(cells, cols.state));
    if (state === null) messages.push(`“${cell(cells, cols.state)}” isn't a state or union territory of India.`);
    const parsed = accountCreateSchema.safeParse({
      code: /^[A-Z0-9-]{1,30}$/.test(code) ? code : "X",
      name,
      type,
      subtype,
      description: cell(cells, cols.notes) || null,
      bankName: cell(cells, cols.bank) || null,
      gstin: cell(cells, cols.gstin).replace(/\s+/g, "") || null,
      pan: cell(cells, cols.pan).replace(/\s+/g, "") || null,
      state: state ?? null,
      address: cell(cells, cols.address) || null,
      email: cell(cells, cols.email) || null,
      phone: cell(cells, cols.phone) || null,
      interestRate: cell(cells, cols.interest).replace(/%$/, "").trim() || null,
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
          interestRate: v.interestRate, isActive: true, groupId: group!.id, partyType: party,
        },
      },
    });
  }
  return { table, rows: out };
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

async function importLedgers(ctx: ServiceCtx, input: Input): Promise<MasterImportResult> {
  const date = openingDateOf(ctx, input.openingDate);
  const { rows } = await planLedgers(ctx, input, date);
  const todo = rows.filter((r) => r.status === "new" && r.data);
  if (!todo.length) throw badRequest("There are no new ledgers to import in this file.");
  const ws = ctx.workspace.id;
  const done = await prisma.$transaction(
    async (tx) => {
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
        after: { fileName: input.fileName, openingDate: date, count: created.length, ledgers: created.slice(0, 500).map((a) => ({ id: a.id, code: a.code, name: a.name, openingBalance: money2(a.openingBalance) })) },
        ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
      });
      return { created: created.length, openings: withOpening.length };
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
  const c = counts(rows);
  return { kind: "ledgers", ...done, skipped: c.exists, errors: c.error, openingDate: date, notes: [] };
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

function unitOf(raw: string): string | null {
  const k = headerKey(raw);
  const upper = raw.trim().toUpperCase();
  if (UQC[upper]) return upper;
  return UNIT_ALIASES[k] ?? null;
}

/** GST rate as a percentage; a cell formatted as % gives 0.18 for 18%. */
function gstRateOf(raw: string): string | null {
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

type ItemData = {
  item: { name: string; sku: string | null; barcode: string | null; unit: string; hsnCode: string | null; gstRate: string; salesRate: string | null; purchaseRate: string | null; reorderLevel: string | null; valuation: string };
  group: string | null;
  opening: { godown: string | null; quantity: string; value: string } | null;
};

async function planItems(ctx: ServiceCtx, input: Input, date: string) {
  const ws = ctx.workspace.id;
  const table = tableOf(input.fileName, input.bytes, /item|stock|product|inventory/i);
  const found = findColumns(table.rows, ITEM_COLUMNS);
  if ("missing" in found) throw badRequest(missingColumns(found.missing));
  const { at, cols } = found;
  const body = bodyRows(table, at);
  if (body.length > MAX_MASTER_ROWS) throw badRequest(`A file can have at most ${MAX_MASTER_ROWS.toLocaleString("en-IN")} stock items. Split it into smaller files.`);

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
  for (const { row, cells } of body) {
    const messages: string[] = [];
    const name = cell(cells, cols.name).replace(/\s+/g, " ");
    const groupText = cell(cells, cols.group).replace(/\s+/g, " ");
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

    const sku = cell(cells, cols.code) || null;
    if (sku) {
      if (sku.length > 40) messages.push("The item code is longer than 40 characters.");
      else if (itemBySku.has(sku.toLowerCase())) messages.push(`Item code ${sku} is already used by ${itemBySku.get(sku.toLowerCase())!.name}.`);
      else if (seenSku.has(sku.toLowerCase())) messages.push(`Item code ${sku} is also on row ${seenSku.get(sku.toLowerCase())}.`);
      if (!seenSku.has(sku.toLowerCase())) seenSku.set(sku.toLowerCase(), row);
    }
    const barcode = cell(cells, cols.barcode).replace(/\s+/g, "") || null;
    if (barcode) {
      if (barcode.length > 40 || !/^[\x21-\x7E]+$/.test(barcode)) messages.push("The barcode should be up to 40 letters or digits.");
      else if (itemByBarcode.has(barcode)) messages.push(`Barcode ${barcode} is already on ${itemByBarcode.get(barcode)!.name}.`);
      else if (seenBarcode.has(barcode)) messages.push(`Barcode ${barcode} is also on row ${seenBarcode.get(barcode)}.`);
      if (!seenBarcode.has(barcode)) seenBarcode.set(barcode, row);
    }
    const unitText = cell(cells, cols.unit);
    const unit = unitText ? unitOf(unitText) : null;
    if (!unitText) messages.push("The unit is blank.");
    else if (!unit) messages.push(`“${unitText}” isn't a GST unit. Use one such as NOS, PCS, KGS, LTR, MTR or BOX.`);

    let hsn = cell(cells, cols.hsn).replace(/[\s.]/g, "") || null;
    // Excel drops the leading zero of chapters 01–09 when the cell is a number.
    if (hsn && /^\d{3}$|^\d{5}$|^\d{7}$/.test(hsn)) hsn = `0${hsn}`;
    if (hsn && !HSN_RE.test(hsn)) messages.push(`HSN/SAC “${cell(cells, cols.hsn)}” should be 4, 6 or 8 digits.`);
    const gstText = cell(cells, cols.gst);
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
    const salesRate = money(cell(cells, cols.sales), "Sales rate");
    const purchaseRate = money(cell(cells, cols.purchase), "Purchase rate");
    const reorderText = cell(cells, cols.reorder);
    const reorderLevel = reorderText ? parseQuantity(reorderText) : null;
    if (reorderText && reorderLevel === null) messages.push(`Reorder level “${reorderText}” isn't a quantity.`);
    const valuation = valuationOf(cell(cells, cols.valuation));
    if (!valuation) messages.push(`Valuation “${cell(cells, cols.valuation)}” should be Average or FIFO.`);

    let group: string | null = null;
    if (groupText) {
      if (groupText.length > 80) messages.push("The stock group name is longer than 80 characters.");
      group = groupNames.get(groupText.toLowerCase()) ?? newGroups.get(groupText.toLowerCase()) ?? groupText;
      if (!groupNames.has(groupText.toLowerCase())) newGroups.set(groupText.toLowerCase(), group);
    }

    // Opening stock: quantity with a rate, or with a total value.
    let opening: ItemData["opening"] = null;
    const qtyText = cell(cells, cols.openingQty);
    const rateText = cell(cells, cols.openingRate);
    const valueText = cell(cells, cols.openingValue);
    const godownText = cell(cells, cols.godown).replace(/\s+/g, " ");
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

    base.group = group ?? "";
    base.detail = [unit ?? unitText, `GST ${gstRate ?? gstText}%`, hsn ? `HSN ${hsn}` : null, sku].filter(Boolean).join(" · ");
    base.opening = opening ? `${Number(opening.quantity)} ${unit ?? ""} = ${opening.value}${opening.godown ? ` in ${opening.godown}` : ""}` : null;
    if (messages.length || !unit || gstRate === null || !valuation) {
      out.push(base);
      continue;
    }
    out.push({
      ...base,
      status: "new",
      data: { item: { name, sku, barcode, unit, hsnCode: hsn, gstRate, salesRate, purchaseRate, reorderLevel, valuation }, group, opening },
    });
  }
  const used = out.filter((r) => r.status === "new");
  const notes: string[] = [];
  const groupsUsed = [...new Set(used.map((r) => r.data!.group).filter((g): g is string => Boolean(g && !groupNames.has(g.toLowerCase()))))];
  const godownsUsed = [...new Set(used.map((r) => r.data!.opening?.godown).filter((g): g is string => Boolean(g && !godownByName.has(g.toLowerCase()))))];
  if (groupsUsed.length) notes.push(`New stock group${groupsUsed.length === 1 ? "" : "s"} will be added: ${list(groupsUsed)}.`);
  if (godownsUsed.length) notes.push(`New godown${godownsUsed.length === 1 ? "" : "s"} will be added: ${list(godownsUsed)}.`);
  return { table, rows: out, notes };
}

async function importItems(ctx: ServiceCtx, input: Input): Promise<MasterImportResult> {
  const fixed = ctx.workspace.settings?.stockOpeningDate ? isoDate(ctx.workspace.settings.stockOpeningDate) : null;
  const date = fixed ?? openingDateOf(ctx, input.openingDate);
  const { rows, notes } = await planItems(ctx, input, date);
  const todo = rows.filter((r) => r.status === "new" && r.data);
  if (!todo.length) throw badRequest("There are no new stock items to import in this file.");
  const ws = ctx.workspace.id;
  const done = await prisma.$transaction(
    async (tx) => {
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
      const godownWanted = [...new Map(todo.filter((r) => r.data!.opening?.godown).map((r) => [r.data!.opening!.godown!.toLowerCase(), r.data!.opening!.godown!])).values()];
      const godowns = godownWanted.length ? await tx.godown.findMany({ where: { workspaceId: ws, name: { in: godownWanted, mode: "insensitive" } }, select: { id: true, name: true } }) : [];
      const godownId = new Map(godowns.map((g) => [g.name.toLowerCase(), g.id]));
      const missingGodowns = godownWanted.filter((g) => !godownId.has(g.toLowerCase()));
      if (missingGodowns.length) for (const g of await tx.godown.createManyAndReturn({ data: missingGodowns.map((name) => ({ workspaceId: ws, name })), select: { id: true, name: true } })) godownId.set(g.name.toLowerCase(), g.id);

      const created = await tx.stockItem.createManyAndReturn({
        data: todo.map((r) => ({ ...r.data!.item, workspaceId: ws, groupId: r.data!.group ? groupId.get(r.data!.group.toLowerCase())! : null, isActive: true })),
        select: { id: true, name: true },
      });
      const idOf = new Map(created.map((i) => [i.name.toLowerCase(), i.id]));
      const openings = todo
        .filter((r) => r.data!.opening)
        .map((r) => ({
          workspaceId: ws,
          itemId: idOf.get(r.data!.item.name.toLowerCase())!,
          godownId: r.data!.opening!.godown ? godownId.get(r.data!.opening!.godown.toLowerCase())! : fallback.id,
          quantity: r.data!.opening!.quantity,
          value: r.data!.opening!.value,
        }));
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
        after: { fileName: input.fileName, openingDate: date, count: created.length, newGroups: missingGroups, newGodowns: missingGodowns, items: created.slice(0, 500) },
        ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
      });
      return { created: created.length, openings: openings.length };
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
  const c = counts(rows);
  return { kind: "items", ...done, skipped: c.exists, errors: c.error, openingDate: date, notes };
}

// ───────────────────────────── Entry points ─────────────────────────────

export async function previewMasters(ctx: ServiceCtx, kind: MasterKind, input: Input): Promise<MasterPreview> {
  requireMasters(ctx);
  const fixed = kind === "items" && ctx.workspace.settings?.stockOpeningDate ? isoDate(ctx.workspace.settings.stockOpeningDate) : null;
  const date = fixed ?? openingDateOf(ctx, input.openingDate);
  const plan = kind === "ledgers" ? { ...(await planLedgers(ctx, input, date)), notes: [] as string[] } : await planItems(ctx, input, date);
  const rows = plan.rows.map(publicRow);
  if (!rows.length) throw badRequest("There are no rows under the column headings.");
  return { kind, fileName: input.fileName, sheet: plan.table.sheet, openingDate: date, openingDateFixed: Boolean(fixed), notes: plan.notes, rows, counts: counts(rows) };
}

export async function importMasters(ctx: ServiceCtx, kind: MasterKind, input: Input): Promise<MasterImportResult> {
  requireMasters(ctx);
  try {
    return kind === "ledgers" ? await importLedgers(ctx, input) : await importItems(ctx, input);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const message = e instanceof Error ? e.message : "";
    if (/Posting period closed through/.test(message)) throw badRequest("The books are closed on the opening date. Choose a later opening date.");
    throw e;
  }
}
