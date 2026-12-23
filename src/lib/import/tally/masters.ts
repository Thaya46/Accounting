/**
 * Brings Tally's masters in: ledger groups, ledgers with opening balances and unpaid bills, godowns and stock
 * items with opening stock. The browser reads the file and sends it here in parts; each part is checked by
 * the same rules as the spreadsheet import, then created in one database transaction.
 *
 * Details BIZACC can't keep as they are (a GSTIN that isn't valid, an unknown unit) are left out and noted,
 * rather than holding back the ledger or item: its vouchers need it.
 */
import type { AccountType } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest } from "@/lib/errors";
import { addDays, formatDate, isoDate, parseISODate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import { ensureTallyGroups } from "@/lib/accounting/tally-groups";
import { isDebitNormal } from "@/lib/accounting/journal";
import { keepsBills, MAX_OPENING_BILLS, openingRows, type OpeningBill } from "@/lib/accounting/opening-bills";
import { writeOpeningBalance } from "@/lib/accounting/opening";
import { statementDate } from "@/lib/accounting/statement-parse";
import { HSN_RE } from "@/lib/accounting/invoice-math";
import type { ServiceCtx } from "@/lib/accounting/transactions";
import { accountCreateSchema } from "@/lib/workspace-admin/accounts";
import { closedThrough, counts, createItems, createLedgers, groupAlias, gstRateOf, openingDateOf, planItems, planLedgers, publicRow, requireMasters, stateCode, unitOf, type MasterRow, type NewGroup, type SourceRow } from "../masters";
import { nameKey, type TallyGroup, type TallyItem, type TallyLedger, type TallyOpeningBill } from "./file";

export type Mode = "check" | "import";
export type MastersResult = { rows: MasterRow[]; counts: Record<MasterRow["status"], number>; created: number; openings: number; bills: number };
const TX = { maxWait: 10_000, timeout: 120_000 } as const;

// ───────────────────────────── Groups ─────────────────────────────

/** The groups to add, parents first. */
async function newGroupsOf(workspaceId: string, file: TallyGroup[]) {
  await ensureTallyGroups(workspaceId);
  const known = new Map((await prisma.accountGroup.findMany({ where: { workspaceId }, select: { name: true, nature: true, affectsGrossProfit: true } })).map((g) => [nameKey(g.name), g]));
  const find = (name: string) => known.get(nameKey(name)) ?? known.get(nameKey(groupAlias(name) ?? ""));
  const out: (NewGroup & { gross: boolean })[] = [];
  let left = file.filter((g) => g.name.length >= 2 && !find(g.name));
  // Each round adds the groups whose parent is there; what remains has a parent the file doesn't name.
  while (left.length) {
    const ready = left.filter((g) => !g.parent || find(g.parent));
    const take = ready.length ? ready : left;
    for (const g of take) {
      const parent = g.parent ? find(g.parent) : undefined;
      const own: AccountType = g.revenue ? (g.debit ? "EXPENSE" : "INCOME") : g.debit ? "ASSET" : "LIABILITY";
      const made = { name: g.name.slice(0, 120), nature: parent?.nature ?? own, affectsGrossProfit: parent?.affectsGrossProfit ?? g.gross };
      out.push({ name: made.name, parent: parent?.name ?? null, nature: made.nature, gross: made.affectsGrossProfit });
      known.set(nameKey(g.name), made);
    }
    left = left.filter((g) => !take.includes(g));
  }
  return out;
}

export async function tallyGroups(ctx: ServiceCtx, input: { mode: Mode; fileName: string; groups: TallyGroup[] }) {
  requireMasters(ctx);
  const ws = ctx.workspace.id;
  const todo = await newGroupsOf(ws, input.groups);
  if (input.mode === "import" && todo.length) {
    await prisma.$transaction(async (tx) => {
      const ids = new Map((await tx.accountGroup.findMany({ where: { workspaceId: ws }, select: { id: true, name: true } })).map((g) => [nameKey(g.name), g.id]));
      let sortOrder = 1000;
      for (const g of todo) {
        const made = await tx.accountGroup.create({ data: { workspaceId: ws, name: g.name, parentGroupId: g.parent ? (ids.get(nameKey(g.parent)) ?? null) : null, nature: g.nature, isPrimary: !g.parent, affectsGrossProfit: g.gross, sortOrder: sortOrder++ } });
        ids.set(nameKey(g.name), made.id);
      }
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "IMPORT", action: "GROUPS_IMPORTED", after: { fileName: input.fileName, count: todo.length, groups: todo.slice(0, 500).map((g) => `${g.name} (${g.parent ?? "primary"})`) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    }, TX);
  }
  return { created: todo.length, names: todo.slice(0, 200).map((g) => g.name) };
}

// ───────────────────────────── Ledgers ─────────────────────────────

const OPTIONAL = {
  gstin: ["gstin", "GSTIN"], pan: ["pan", "PAN"], address: ["address", "Address"], email: ["email", "Email"], phone: ["phone", "Phone number"],
  creditDays: ["creditDays", "Credit period"], creditLimit: ["creditLimit", "Credit limit"], bank: ["bankName", "Bank name"],
} as const;

function ledgerRow(l: TallyLedger, row: number): SourceRow {
  const notes: string[] = [];
  const v: Record<string, string> = { name: l.name, group: l.parent };
  for (const [key, [field, label]] of Object.entries(OPTIONAL) as [keyof typeof OPTIONAL, (typeof OPTIONAL)[keyof typeof OPTIONAL]][]) {
    const value = l[key];
    if (!value) continue;
    if (accountCreateSchema.shape[field].safeParse(value).success) v[key] = value;
    else notes.push(`${label} “${value}” isn't valid, so it's left out.`);
  }
  if (l.state) {
    if (stateCode(l.state)) v.state = l.state;
    else notes.push(`State “${l.state}” isn't an Indian state, so it's left out.`);
  }
  const opening = dec(l.opening);
  if (!opening.isZero()) v[opening.gt(0) ? "openingDr" : "openingCr"] = money2(opening.abs());
  return { row, get: (key) => v[key] ?? "", notes };
}

/** When a bill falls due: "30 Days" from its date, or a date written out. */
export function dueDate(credit: string | undefined, date: string, fallbackDays?: number | null): string {
  const days = /^\s*(\d{1,4})\s*(d|day|days)?\.?\s*$/i.exec(credit ?? "");
  if (days) return addDays(date, Number(days[1]));
  const months = /^\s*(\d{1,2})\s*months?\s*$/i.exec(credit ?? "");
  if (months) return addDays(date, Number(months[1]) * 30);
  const on = credit ? statementDate(credit.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")) : null;
  if (on && on >= date) return on;
  return fallbackDays ? addDays(date, fallbackDays) : date;
}

/** A party's opening bills in BIZACC's terms: what is owed, bill by bill. Advances stay in the balance, on account. */
export function openingBillsOf(bills: TallyOpeningBill[], customer: boolean, openingDate: string, creditDays?: number | null): OpeningBill[] {
  const out = new Map<string, OpeningBill>();
  for (const b of bills) {
    const owed = customer ? dec(b.amount) : dec(b.amount).neg();
    if (!owed.gt(0)) continue;
    const date = b.date && b.date <= openingDate ? b.date : openingDate;
    const due = dueDate(b.credit, date, creditDays);
    const was = out.get(b.ref);
    out.set(b.ref, was ? { ...was, amount: money2(owed.plus(was.amount)) } : { ref: b.ref, date, due, amount: money2(owed) });
  }
  return [...out.values()].slice(0, MAX_OPENING_BILLS);
}

export async function tallyLedgers(ctx: ServiceCtx, input: { mode: Mode; fileName: string; openingDate: string; groups: TallyGroup[]; ledgers: TallyLedger[]; profit?: string }): Promise<MastersResult> {
  requireMasters(ctx);
  const ws = ctx.workspace.id;
  const date = openingDateOf(ctx, input.openingDate);
  const closed = closedThrough(ctx);
  const byRow = new Map(input.ledgers.map((l, i) => [i + 1, l]));
  const rows = await planLedgers(ctx, input.ledgers.map((l, i) => ledgerRow(l, i + 1)), date, input.mode === "check" ? await newGroupsOf(ws, input.groups) : []);

  // Ledgers already here (Cash, or ones made by hand) take their opening balance from the file if they have none.
  const here = await prisma.account.findMany({ where: { workspaceId: ws, OR: [{ name: { in: rows.filter((r) => r.status === "exists").map((r) => r.name), mode: "insensitive" } }, { subtype: "RETAINED_EARNINGS" }] }, include: { group: { select: { name: true } }, _count: { select: { billAllocations: { where: { transactionId: null } } } } } });
  const hereByName = new Map(here.map((a) => [nameKey(a.name), a]));
  const updates: { account: (typeof here)[number]; natural: string }[] = [];
  const bills: { row: MasterRow; account?: (typeof here)[number]; bills: OpeningBill[] }[] = [];
  const setOpening = (row: MasterRow, account: (typeof here)[number], opening: Decimal, what: string) => {
    if (opening.isZero()) return;
    const natural = isDebitNormal(account.type) ? opening : opening.neg();
    const now = dec(account.openingBalance);
    row.opening = `${money2(opening.abs())} ${opening.gt(0) ? "Dr" : "Cr"}`;
    if (account.type === "INCOME" || account.type === "EXPENSE") row.messages = ["Income and expense ledgers don't carry opening balances here, so its opening balance is left out."];
    else if (now.eq(natural)) row.messages = [`${what} Its opening balance is the same.`];
    else if (!now.isZero()) row.messages = [`${what} Its opening balance here is ${money2(now)}, which is kept.`];
    else if (closed && date <= closed) row.messages = [`The books are closed through ${formatDate(closed)}, so its opening balance can't be set.`];
    else if (account.currency && account.currency !== ctx.workspace.defaultCurrency) row.messages = [`It's kept in ${account.currency} here: set its opening balance yourself.`];
    else {
      row.messages = [`${what} Its opening balance will be set.`];
      updates.push({ account, natural: money2(natural) });
    }
  };
  for (const r of rows) {
    const l = byRow.get(r.row)!;
    if (r.status === "error") continue;
    if (r.status === "exists") {
      const a = hereByName.get(nameKey(r.name));
      if (!a) continue;
      r.group = a.group?.name ?? r.group;
      setOpening(r, a, dec(l.opening), "Already in your ledgers.");
      if (l.bills?.length && keepsBills(a) && !a._count.billAllocations && (updates.some((u) => u.account.id === a.id) || !dec(a.openingBalance).isZero())) bills.push({ row: r, account: a, bills: openingBillsOf(l.bills, a.type === "ASSET", a.openingBalanceDate && !dec(a.openingBalance).isZero() ? isoDate(a.openingBalanceDate) : date, a.creditDays) });
    } else if (l.bills?.length && r.data && keepsBills({ type: r.data.account.type, subtype: r.data.account.subtype ?? null, partyType: r.data.account.partyType ?? null })) {
      bills.push({ row: r, bills: openingBillsOf(l.bills, r.data.account.type === "ASSET", date, r.data.account.creditDays) });
    }
  }
  for (const b of bills) if (b.bills.length) b.row.detail += `${b.row.detail ? " · " : ""}${b.bills.length} unpaid ${b.bills.length === 1 ? "bill" : "bills"}`;
  if (input.profit && !dec(input.profit).isZero()) {
    const retained = here.find((a) => a.subtype === "RETAINED_EARNINGS");
    const row: MasterRow = { row: 0, name: "Profit & Loss A/c", group: retained?.group?.name ?? "", detail: retained ? `Kept in ${retained.name}` : "", opening: null, status: "exists", messages: [] };
    if (retained) setOpening(row, retained, dec(input.profit), `Profit of earlier years goes to ${retained.name}.`);
    else Object.assign(row, { status: "error", messages: ["This workspace has no Retained Earnings ledger to put earlier years' profit in."] });
    rows.unshift(row);
  }

  const todo = rows.filter((r) => r.status === "new" && r.data);
  const billCount = bills.reduce((s, b) => s + b.bills.length, 0);
  const result = { rows: rows.map((r) => publicRow(r)), counts: counts(rows), created: 0, openings: todo.filter((r) => !dec(r.data!.natural).isZero()).length + updates.length, bills: billCount };
  if (input.mode === "check" || (!todo.length && !updates.length && !billCount)) return result;
  await prisma.$transaction(async (tx) => {
    const made = todo.length ? (await createLedgers(tx, ctx, todo, date, input.fileName)).created : [];
    const idOf = new Map(made.map((a) => [nameKey(a.name), a.id]));
    for (const u of updates) {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${u.account.id} FOR UPDATE`;
      await writeOpeningBalance(tx, ctx, await tx.account.findUniqueOrThrow({ where: { id: u.account.id } }), u.natural, date);
    }
    const data = bills.flatMap((b) => {
      const id = b.account?.id ?? idOf.get(nameKey(b.row.name));
      const from = b.account?.openingBalanceDate && !dec(b.account.openingBalance).isZero() ? isoDate(b.account.openingBalanceDate) : date;
      return id ? openingRows(ws, id, b.bills, from) : [];
    });
    if (data.length) {
      await tx.billAllocation.createMany({ data });
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "IMPORT", action: "OPENING_BILLS_IMPORTED", after: { fileName: input.fileName, openingDate: date, count: data.length }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    }
    result.created = made.length;
  }, TX);
  return result;
}

// ───────────────────────────── Stock items ─────────────────────────────

/** Every unit a stock item can come in: BIZACC keeps GST's unit codes, so others are "Others". */
export const tallyUnit = (unit: string) => unitOf(unit) ?? "OTH";

export async function tallyItems(ctx: ServiceCtx, input: { mode: Mode; fileName: string; openingDate: string; godowns: string[]; items: TallyItem[] }): Promise<MastersResult & { godowns: number }> {
  requireMasters(ctx);
  const ws = ctx.workspace.id;
  const fixed = ctx.workspace.settings?.stockOpeningDate ? isoDate(ctx.workspace.settings.stockOpeningDate) : null;
  const date = fixed ?? openingDateOf(ctx, input.openingDate);
  const aliases = input.items.map((i) => i.alias).filter((a): a is string => Boolean(a));
  const taken = new Set((await prisma.stockItem.findMany({ where: { workspaceId: ws, sku: { in: aliases, mode: "insensitive" } }, select: { sku: true } })).map((i) => i.sku!.toLowerCase()));
  const source = input.items.map((i, n): SourceRow => {
    const notes = [...(i.notes ?? [])];
    const v: Record<string, string> = { name: i.name, group: i.parent, unit: tallyUnit(i.unit), gst: i.gst ?? "", sales: i.sales ?? "", purchase: i.purchase ?? "", valuation: i.fifo ? "FIFO" : "" };
    if (!unitOf(i.unit)) notes.push(i.unit ? `Unit “${i.unit}” isn't one of GST's units, so it's kept as OTH (Others).` : "It has no unit, so it's kept as OTH (Others).");
    if (gstRateOf(v.gst) === null) {
      notes.push(`GST rate “${v.gst}” isn't a rate, so it's left out.`);
      v.gst = "";
    }
    const hsn = i.hsn ?? "";
    if (hsn && !HSN_RE.test(hsn)) notes.push(`HSN/SAC “${hsn}” isn't 4, 6 or 8 digits, so it's left out.`);
    else v.hsn = hsn;
    if (i.alias && i.alias.length <= 40 && !taken.has(i.alias.toLowerCase())) {
      v.code = i.alias;
      taken.add(i.alias.toLowerCase());
    }
    return { row: n + 1, get: (key) => v[key] ?? "", stock: i.opening, ...(notes.length ? { notes } : {}) };
  });
  const { rows } = await planItems(ctx, source, date);
  for (const r of rows) if (r.status === "exists" && input.items[r.row - 1].opening.length) r.messages = ["Already in your stock items, so it's left as it is, with its opening stock here."];
  const known = new Set((await prisma.godown.findMany({ where: { workspaceId: ws }, select: { name: true } })).map((g) => nameKey(g.name)));
  const godowns = [...new Map(input.godowns.filter((g) => g && g.length <= 80 && !known.has(nameKey(g))).map((g) => [nameKey(g), g])).values()];
  const todo = rows.filter((r) => r.status === "new" && r.data);
  const result = { rows: rows.map((r) => publicRow(r)), counts: counts(rows), created: 0, openings: todo.filter((r) => r.data!.openings.length).length, bills: 0, godowns: godowns.length };
  if (input.mode === "check" || (!todo.length && !godowns.length)) return result;
  await prisma.$transaction(async (tx) => {
    if (godowns.length) await tx.godown.createMany({ data: godowns.map((name) => ({ workspaceId: ws, name })) });
    if (todo.length) result.created = (await createItems(tx, ctx, todo, { date, fixed, fileName: input.fileName })).created;
  }, TX);
  return result;
}

// ───────────────────────────── Balances ─────────────────────────────

/** Compares what ledgers come to here with what the file adds up to, both debit-positive. */
export async function tallyBalances(ctx: ServiceCtx, input: { asOf: string; rows: { name: string; amount: string }[] }) {
  requireMasters(ctx);
  const ws = ctx.workspace.id;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.asOf)) throw badRequest("Choose a date.");
  const accounts = await prisma.account.findMany({ where: { workspaceId: ws }, select: { id: true, name: true, subtype: true } });
  const byName = new Map(accounts.map((a) => [nameKey(a.name), a]));
  const retained = accounts.find((a) => a.subtype === "RETAINED_EARNINGS");
  const sums = await prisma.journalLine.groupBy({ by: ["accountId"], where: { workspaceId: ws, journalEntry: { date: { lte: parseISODate(input.asOf) } } }, _sum: { debit: true, credit: true } });
  const net = new Map(sums.map((s) => [s.accountId, dec(s._sum.debit).minus(dec(s._sum.credit))]));
  const different: { id: string | null; name: string; file: string; here: string }[] = [];
  let same = 0;
  for (const r of input.rows) {
    const a = byName.get(nameKey(r.name)) ?? (nameKey(r.name) === "profit & loss a/c" ? retained : undefined);
    const here = (a && net.get(a.id)) || new Decimal(0);
    if (a && here.eq(dec(r.amount))) same++;
    else if (a || !dec(r.amount).isZero()) different.push({ id: a?.id ?? null, name: r.name, file: money2(r.amount), here: a ? money2(here) : "" });
  }
  return { same, different: different.slice(0, 300), more: Math.max(0, different.length - 300) };
}
