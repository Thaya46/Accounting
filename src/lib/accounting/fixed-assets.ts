/**
 * The fixed asset register: every asset with its cost, useful life and depreciation, how it was
 * sold or scrapped, and the two statements that come out of it: the fixed asset note for the
 * balance sheet and the blocks of assets for income tax. The arithmetic is in asset-rules.ts.
 */
import { Prisma, type TransactionStatus } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { addDays, financialYearFor, financialYearRange, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, formatMoney, money2 } from "@/lib/money";
import { isMoneyAccount } from "./account-roles";
import {
  assetClass, carriedBasis, basisFor, fyOf, isAssetClass, isMethod, plan, revisedBasis, taxBlocks, usedUnderHalf, yearCharge,
  type AssetTerms, type Fy, type Method, type TaxAsset,
} from "./asset-rules";
import { ensureLedger } from "./system-ledgers";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";

const DEAD: TransactionStatus[] = ["REVERSED", "REJECTED"];
const stands = (t: { status: TransactionStatus } | null | undefined) => Boolean(t && !DEAD.includes(t.status));

export const DEPRECIATION_LEDGER = { name: "Depreciation", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Yearly depreciation on fixed assets, posted at the year end." } as const;
const GAIN_LEDGER = { name: "Profit on Sale of Fixed Assets", type: "INCOME", subtype: null, groups: ["Indirect Incomes"], description: "What fixed assets were sold for above their book value." } as const;
const LOSS_LEDGER = { name: "Loss on Sale of Fixed Assets", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Book value of fixed assets sold for less, scrapped or lost." } as const;

export type Basis = "LEDGER" | "ASSET";
export type DisposalKind = "SOLD" | "SCRAPPED" | "LOST";
export const DISPOSAL_LABEL: Record<DisposalKind, string> = { SOLD: "Sold", SCRAPPED: "Scrapped", LOST: "Lost or destroyed" };

export async function depreciationBasis(db: Tx, workspaceId: string): Promise<Basis> {
  const s = await db.workspaceSettings.findUnique({ where: { workspaceId }, select: { depreciationBasis: true } });
  return s?.depreciationBasis === "ASSET" ? "ASSET" : "LEDGER";
}

const INCLUDE = {
  account: { select: { id: true, name: true } },
  charges: { include: { transaction: { select: { id: true, number: true, status: true } } }, orderBy: { fyStart: "asc" } },
  purchase: { select: { id: true, number: true } },
  disposal: { select: { id: true, number: true, status: true } },
} satisfies Prisma.FixedAssetInclude;
type Row = Prisma.FixedAssetGetPayload<{ include: typeof INCLUDE }>;

/** An asset with the depreciation and disposal that still stand (entries later reversed or rejected don't count). */
export type Asset = ReturnType<typeof readAsset>;
function readAsset(a: Row) {
  const charges = a.charges.filter((c) => stands(c.transaction)).map((c) => ({ fyStart: isoDate(c.fyStart), amount: money2(c.amount), posted: c.transaction.status === "POSTED", transaction: { id: c.transaction.id, number: c.transaction.number } }));
  const gone = Boolean(a.disposalKind && a.disposedOn && (!a.disposalTxnId || stands(a.disposal)));
  const method: Method = isMethod(a.method) ? a.method : "SLM";
  const cost = money2(a.cost), openingDepreciation = money2(a.openingDepreciation);
  const accumulated = charges.reduce((s, c) => s.plus(dec(c.amount)), dec(openingDepreciation));
  const terms: AssetTerms = {
    cost, residual: money2(a.residual), method, lifeYears: a.lifeYears?.toString() ?? null, putToUse: isoDate(a.putToUse), shifts: a.shifts,
    slmYearly: a.slmYearly?.toString() ?? null, wdvRate: a.wdvRate?.toString() ?? null,
  };
  return {
    id: a.id, code: a.code, name: a.name, classKey: a.classKey, account: a.account, cost, purchaseDate: isoDate(a.purchaseDate), putToUse: terms.putToUse,
    terms, openingDate: a.openingDate ? isoDate(a.openingDate) : null, openingDepreciation, charges, accumulated: money2(accumulated), bookValue: money2(dec(cost).minus(accumulated)),
    taxRate: a.taxRate?.toString() ?? null, taxOpening: a.taxOpening ? money2(a.taxOpening) : null,
    location: a.location, serialNumber: a.serialNumber, supplier: a.supplier, billNumber: a.billNumber, note: a.note, purchase: a.purchase,
    disposal: gone
      ? { kind: a.disposalKind as DisposalKind, date: isoDate(a.disposedOn!), proceeds: money2(a.proceeds ?? 0), transaction: a.disposal ? { id: a.disposal.id, number: a.disposal.number, posted: a.disposal.status === "POSTED" } : null }
      : null,
  };
}

export async function loadAssets(db: Tx, workspaceId: string, where: Prisma.FixedAssetWhereInput = {}): Promise<Asset[]> {
  return (await db.fixedAsset.findMany({ where: { workspaceId, ...where }, include: INCLUDE, orderBy: { code: "asc" } })).map(readAsset);
}

// ───────────────────────────── One year, asset by asset ─────────────────────────────

/** The first year the register charges depreciation on an asset. */
const firstYear = (a: Asset, startMonth: number) => (a.openingDate ? fyOf(addDays(a.openingDate, 1), startMonth) : fyOf(a.putToUse, startMonth));
const chargeIn = (a: Asset, fy: Fy) => a.charges.filter((c) => c.fyStart === fy.from);
/** Book value when `fy` began, or the cost for an asset that came in during it. */
const valueAt = (a: Asset, fy: Fy) => a.charges.filter((c) => c.fyStart < fy.from).reduce((s, c) => s.minus(dec(c.amount)), dec(a.cost).minus(dec(a.openingDepreciation)));

/** The earliest year before `fy` whose depreciation isn't booked on the asset, if any. */
function unbookedBefore(a: Asset, fy: Fy, startMonth: number): string | null {
  let value = dec(a.cost).minus(dec(a.openingDepreciation));
  for (let y = firstYear(a, startMonth); y.from < fy.from; y = financialYearRange(y.startYear + 1, startMonth)) {
    const booked = chargeIn(a, y);
    if (!booked.length && dec(yearCharge(a.terms, y, value, startMonth).amount).gt(0)) return y.label;
    value = booked.reduce((s, c) => s.minus(dec(c.amount)), value);
  }
  return null;
}

export type AssetYearRow = {
  assetId: string; code: string; name: string; accountId: string; ledger: string; opening: string; added: string; amount: string; days: number;
  terms: string; note: string | null;
  /** An earlier year isn't booked, so the figure is off. */
  missing: string | null;
  /** The most that can go: what is left above the residual value. */
  limit: string;
};

const trim = (v: string) => dec(v).toString();
export function termsText(t: AssetTerms): string {
  if (t.method === "NONE") return "Not depreciated";
  const shifts = t.shifts === 3 ? ", three shifts" : t.shifts === 2 ? ", two shifts" : "";
  return t.method === "SLM" ? `Straight line, ${trim(String(t.lifeYears ?? 0))} years${shifts}` : `Written down at ${trim(String(t.wdvRate ?? 0))}%, ${trim(String(t.lifeYears ?? 0))} years${shifts}`;
}

/** The year's depreciation still to book on each asset. */
export function yearRows(assets: Asset[], fy: Fy, startMonth: number): AssetYearRow[] {
  const rows: AssetYearRow[] = [];
  for (const a of assets) {
    if (a.terms.method === "NONE" || a.putToUse > fy.to || firstYear(a, startMonth).from > fy.from || chargeIn(a, fy).length) continue;
    // An asset sold in the year had its share booked with the sale.
    if (a.disposal && a.disposal.date <= fy.to) continue;
    const value = valueAt(a, fy);
    const c = yearCharge(a.terms, fy, value, startMonth);
    const left = Decimal.max(value.minus(dec(a.terms.residual)), 0);
    if (left.isZero()) continue;
    const isNew = a.purchaseDate >= fy.from && !a.openingDate;
    rows.push({
      assetId: a.id, code: a.code, name: a.name, accountId: a.account.id, ledger: a.account.name, opening: isNew ? "0.00" : money2(value), added: isNew ? a.cost : "0.00",
      amount: c.amount, days: c.days, terms: termsText(a.terms), limit: money2(left), missing: unbookedBefore(a, fy, startMonth),
      note: c.note === "OVER" ? "Its useful life is over: what is left above the residual value goes now." : c.note === "LAST" ? "Its useful life ends in this year." : a.putToUse > fy.from ? `In use from ${formatDate(a.putToUse)}.` : null,
    });
  }
  return rows;
}

// ───────────────────────────── The register page ─────────────────────────────

const requireView = (ctx: ServiceCtx) => {
  if (!ctx.permissions.has("REPORTS_VIEW") && !ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("The fixed asset register needs permission to view reports.");
};
const requireEdit = (ctx: ServiceCtx) => {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Changing the fixed asset register needs permission to manage accounts.");
};
export const FIXED_LEDGERS = { type: "ASSET", subtype: "FIXED_ASSET" } as const;

export type PurchaseToAdd = { transactionId: string; number: number; date: string; accountId: string; ledger: string; description: string; supplier: string | null; billNumber: string | null; left: string };

/** Amounts booked to fixed asset ledgers that the register doesn't have yet. */
export async function purchasesToAdd(db: Tx, workspaceId: string, only?: { transactionId: string; accountId: string }): Promise<PurchaseToAdd[]> {
  const rows = await db.$queryRaw<{ transactionId: string; number: number; date: Date; accountId: string; ledger: string; description: string; supplier: string | null; billNumber: string | null; booked: string; registered: string }[]>`
    SELECT t.id AS "transactionId", t.number, t.date, a.id AS "accountId", a.name AS ledger, t.description, t."partyName" AS supplier, t."invoiceNumber" AS "billNumber",
      SUM(l.debit)::text AS booked,
      (SELECT COALESCE(SUM(f.cost),0) FROM fixed_assets f WHERE f."purchaseTxnId" = t.id AND f."accountId" = a.id)::text AS registered
    FROM transactions t
    JOIN journal_lines l ON l."journalEntryId" = t."journalEntryId"
    JOIN accounts a ON a.id = l."accountId" AND a.type = 'ASSET' AND a.subtype = 'FIXED_ASSET'
    WHERE t."workspaceId" = ${workspaceId} AND t.status = 'POSTED' AND l.debit > 0
      AND (${only?.transactionId ?? null}::text IS NULL OR (t.id = ${only?.transactionId ?? null} AND a.id = ${only?.accountId ?? null}))
    GROUP BY t.id, a.id
    ORDER BY t.date DESC, t.number DESC`;
  return rows
    .map((r) => ({ transactionId: r.transactionId, number: Number(r.number), date: isoDate(r.date), accountId: r.accountId, ledger: r.ledger, description: r.description, supplier: r.supplier, billNumber: r.billNumber, left: money2(dec(r.booked).minus(dec(r.registered))) }))
    .filter((r) => dec(r.left).gt(0));
}

export type LedgerCheck = { accountId: string; name: string; books: string; register: string; difference: string };

/** Each fixed asset ledger's balance beside what the register says it should be. */
async function ledgerChecks(db: Tx, workspaceId: string, assets: Asset[]): Promise<LedgerCheck[]> {
  const ledgers = await db.$queryRaw<{ id: string; name: string; balance: string }[]>`
    SELECT a.id, a.name, COALESCE(SUM(l.debit - l.credit),0)::text AS balance
    FROM accounts a LEFT JOIN journal_lines l ON l."accountId" = a.id
    WHERE a."workspaceId" = ${workspaceId} AND a.type = 'ASSET' AND a.subtype = 'FIXED_ASSET'
    GROUP BY a.id ORDER BY a.name`;
  return ledgers.map((l) => {
    // Only posted entries are in the ledger yet.
    const register = assets.filter((a) => a.account.id === l.id && !(a.disposal && (!a.disposal.transaction || a.disposal.transaction.posted)))
      .reduce((s, a) => a.charges.filter((c) => c.posted).reduce((x, c) => x.minus(dec(c.amount)), s.plus(dec(a.cost)).minus(dec(a.openingDepreciation))), dec(0));
    return { accountId: l.id, name: l.name, books: money2(l.balance), register: money2(register), difference: money2(dec(l.balance).minus(register)) };
  }).filter((l) => !dec(l.books).isZero() || !dec(l.register).isZero());
}

export async function registerView(ctx: ServiceCtx) {
  requireView(ctx);
  const workspaceId = ctx.workspace.id;
  const [basis, assets, purchases] = await Promise.all([depreciationBasis(prisma, workspaceId), loadAssets(prisma, workspaceId), purchasesToAdd(prisma, workspaceId)]);
  const held = assets.filter((a) => !a.disposal);
  const sum = (pick: (a: Asset) => string) => money2(held.reduce((s, a) => s.plus(dec(pick(a))), dec(0)));
  return {
    basis, assets, purchases,
    checks: basis === "ASSET" ? await ledgerChecks(prisma, workspaceId, assets) : [],
    totals: { count: held.length, cost: sum((a) => a.cost), accumulated: sum((a) => a.accumulated), bookValue: sum((a) => a.bookValue) },
  };
}

export async function getAsset(ctx: ServiceCtx, id: string) {
  requireView(ctx);
  const [asset] = await loadAssets(prisma, ctx.workspace.id, { id });
  if (!asset) return null;
  const startMonth = ctx.workspace.fyStartMonth;
  const basis = await depreciationBasis(prisma, ctx.workspace.id);
  // The years ahead start after the last one booked.
  const first = firstYear(asset, startMonth);
  const last = asset.charges.at(-1);
  const next = last ? financialYearRange(financialYearFor(last.fyStart, startMonth).startYear + 1, startMonth) : first;
  const ahead = asset.disposal ? [] : plan(asset.terms, next.from > first.from ? next : first, asset.bookValue, startMonth);
  let value = dec(asset.cost).minus(dec(asset.openingDepreciation));
  const booked = asset.charges.map((c) => {
    const opening = value;
    value = value.minus(dec(c.amount));
    return { label: financialYearFor(c.fyStart, startMonth).label, opening: money2(opening), amount: c.amount, closing: money2(value), transaction: c.transaction, posted: c.posted };
  });
  return { asset, basis, booked, ahead };
}

// ───────────────────────────── Adding and changing ─────────────────────────────

const amount = z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "amount");
const blank = <T extends z.ZodTypeAny>(s: T) => z.union([s, z.literal("")]).optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date");
const text = (max: number) => z.string().trim().max(max).optional();
export const assetInput = z.object({
  name: z.string().trim().min(1).max(160),
  code: blank(z.string().trim().regex(/^[A-Za-z0-9/._-]{1,20}$/)),
  classKey: z.string().refine(isAssetClass),
  accountId: z.string().min(1),
  cost: amount, purchaseDate: day, putToUse: day,
  method: z.enum(["SLM", "WDV", "NONE"]),
  lifeYears: blank(z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/)),
  residual: blank(amount),
  shifts: z.enum(["1", "2", "3"]).optional(),
  openingDate: blank(day), openingDepreciation: blank(amount),
  taxRate: blank(z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$|^100$/)), taxOpening: blank(amount),
  location: text(120), serialNumber: text(80), supplier: text(160), billNumber: text(100), note: text(400),
  purchaseTxnId: z.string().optional(),
  /** Several of the same thing: the cost (and depreciation so far) is for all of them together. */
  quantity: z.number().int().min(1).max(100).optional(),
});
export type AssetInput = z.input<typeof assetInput>;

/** What the form says, checked and worked out: everything but the identity of each asset. */
function settle(v: z.output<typeof assetInput>, startMonth: number, today: string) {
  const cost = dec(v.cost), residual = v.method === "NONE" ? dec(0) : dec(v.residual || "0");
  if (!cost.gt(0)) throw badRequest("Enter what the asset cost.");
  if (v.purchaseDate > today) throw badRequest("The purchase date is in the future.");
  if (v.putToUse < v.purchaseDate) throw badRequest("An asset can't be put to use before it was bought.");
  const life = v.method === "NONE" || !v.lifeYears ? null : dec(v.lifeYears);
  if (v.method !== "NONE") {
    if (!life?.gt(0)) throw badRequest("Enter the useful life in years.");
    if (residual.gte(cost)) throw badRequest("The residual value must be less than the cost.");
    if (v.method === "WDV" && !residual.gt(0)) throw badRequest("The written-down value method never reaches nil: enter a residual value (5% of cost is usual), or choose straight line.");
  }
  const openingDate = v.openingDate || null;
  const openingDepreciation = openingDate ? dec(v.openingDepreciation || "0") : dec(0);
  if (openingDate) {
    if (fyOf(openingDate, startMonth).to !== openingDate) throw badRequest("Depreciation so far is up to the last day of a financial year.");
    if (openingDate < v.putToUse) throw badRequest(`The asset wasn't in use yet on ${formatDate(openingDate)}, so it had no depreciation by then.`);
    if (openingDate > today) throw badRequest("Enter depreciation up to a year that has ended.");
    if (openingDepreciation.gt(cost.minus(residual))) throw badRequest("The depreciation so far is more than the cost less the residual value.");
  }
  const setup = { cost, residual, method: v.method, lifeYears: life, putToUse: v.putToUse };
  const basis = openingDate ? carriedBasis(setup, openingDate, openingDepreciation, startMonth) : basisFor(v.method, cost, residual, life);
  return { cost, residual, life, openingDate, openingDepreciation, basis, taxRate: v.taxRate ? dec(v.taxRate) : null, taxOpening: openingDate && v.taxRate ? dec(v.taxOpening || money2(cost.minus(openingDepreciation))) : null };
}

async function fixedLedger(tx: Tx, workspaceId: string, id: string) {
  const account = await tx.account.findFirst({ where: { id, workspaceId, isActive: true, ...FIXED_LEDGERS } });
  if (!account) throw badRequest("Choose a fixed asset ledger. Ledgers under Fixed Assets are in the chart of accounts.");
  return account;
}

/** Splits `total` into `n` equal parts to the paisa; the last takes what rounding leaves. */
const split = (total: Decimal, n: number) => {
  const each = total.div(n).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? total.minus(each.times(n - 1)) : each));
};

export async function addAssets(ctx: ServiceCtx, raw: AssetInput) {
  requireEdit(ctx);
  const v = assetInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const n = v.quantity ?? 1;
  if (n > 1 && v.code) throw badRequest("Leave the code blank for several assets: each gets the next number.");
  const s = settle(v, ctx.workspace.fyStartMonth, today);
  return prisma.$transaction(async (tx) => {
    // One at a time per workspace, so codes and purchase amounts can't be used twice.
    await tx.$queryRaw`SELECT id FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    await fixedLedger(tx, workspaceId, v.accountId);
    if (v.purchaseTxnId) {
      const [purchase] = await purchasesToAdd(tx, workspaceId, { transactionId: v.purchaseTxnId, accountId: v.accountId });
      if (!purchase) throw conflict("Everything that entry put on this ledger is already in the register.");
      if (s.cost.gt(dec(purchase.left))) throw conflict(`Entry ${purchase.number} has only ${money2(purchase.left)} on this ledger that isn't in the register yet.`);
    }
    const codes = await tx.fixedAsset.findMany({ where: { workspaceId }, select: { code: true } });
    const taken = new Set(codes.map((c) => c.code.toUpperCase()));
    if (v.code && taken.has(v.code.toUpperCase())) throw conflict(`Code ${v.code} is already used.`);
    let last = codes.reduce((m, c) => Math.max(m, Number(/^FA-(\d+)$/.exec(c.code)?.[1] ?? 0)), 0);
    const costs = split(s.cost, n), residuals = split(s.residual, n), openings = split(s.openingDepreciation, n), taxes = s.taxOpening ? split(s.taxOpening, n) : null, years = s.basis.slmYearly ? split(dec(s.basis.slmYearly), n) : null;
    const made: { id: string; code: string }[] = [];
    for (let i = 0; i < n; i++) {
      const code = v.code || `FA-${String(++last).padStart(4, "0")}`;
      const asset = await tx.fixedAsset.create({
        data: {
          workspaceId, code, name: v.name, classKey: v.classKey, accountId: v.accountId, cost: money2(costs[i]), purchaseDate: parseISODate(v.purchaseDate), putToUse: parseISODate(v.putToUse),
          method: v.method, lifeYears: s.life?.toFixed(2) ?? null, residual: money2(residuals[i]), slmYearly: years ? money2(years[i]) : null, wdvRate: s.basis.wdvRate === null ? null : dec(s.basis.wdvRate).toFixed(2),
          shifts: assetClass(v.classKey).shift ? Number(v.shifts ?? "1") : 1, openingDate: s.openingDate ? parseISODate(s.openingDate) : null, openingDepreciation: money2(openings[i]),
          taxRate: s.taxRate?.toFixed(2) ?? null, taxOpening: taxes ? money2(taxes[i]) : null, location: v.location || null, serialNumber: n === 1 ? v.serialNumber || null : null,
          supplier: v.supplier || null, billNumber: v.billNumber || null, note: v.note || null, purchaseTxnId: v.purchaseTxnId || null, createdById: ctx.actor.id!, createdByName: ctx.actor.name,
        },
      });
      made.push({ id: asset.id, code });
      await audit(tx, { workspaceId, actor: ctx.actor, entityType: "FIXED_ASSET", entityId: asset.id, action: "CREATED", after: asset, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    }
    return made;
  }, { timeout: 30_000 });
}

/**
 * Changes an asset. Once depreciation is booked on it, its cost, dates and ledger stay as they are;
 * a new life, residual value or method applies from the next year, to the book value left then.
 */
export async function updateAsset(ctx: ServiceCtx, id: string, raw: AssetInput) {
  requireEdit(ctx);
  const v = assetInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const startMonth = ctx.workspace.fyStartMonth;
  const s = settle(v, startMonth, todayInTimeZone(ctx.workspace.timeZone));
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM fixed_assets WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const before = await tx.fixedAsset.findFirst({ where: { id, workspaceId }, include: INCLUDE });
    if (!before) throw notFound("Asset not found.");
    const a = readAsset(before);
    if (a.disposal) throw conflict(`${a.code} has left the business. Reverse the entry for its sale to change it.`);
    if (v.code && v.code.toUpperCase() !== a.code.toUpperCase() && (await tx.fixedAsset.findFirst({ where: { workspaceId, code: { equals: v.code, mode: "insensitive" }, id: { not: id } }, select: { id: true } }))) throw conflict(`Code ${v.code} is already used.`);
    await fixedLedger(tx, workspaceId, v.accountId);
    let basis = s.basis;
    if (a.charges.length) {
      const fixed: [boolean, string][] = [
        [!dec(a.cost).eq(s.cost), "cost"], [a.purchaseDate !== v.purchaseDate, "purchase date"], [a.putToUse !== v.putToUse, "date put to use"], [a.account.id !== v.accountId, "ledger"],
        [a.openingDate !== s.openingDate || !dec(a.openingDepreciation).eq(s.openingDepreciation), "depreciation before the register"],
      ];
      const changed = fixed.filter(([x]) => x).map(([, label]) => label);
      if (changed.length) throw conflict(`Depreciation is already booked on ${a.code}, so its ${changed.join(" and ")} can't change. Reverse that depreciation first.`);
      const same = a.terms.method === v.method && dec(a.terms.residual).eq(s.residual) && dec(a.terms.lifeYears ?? 0).eq(s.life ?? 0);
      if (same) basis = { slmYearly: a.terms.slmYearly === null ? null : String(a.terms.slmYearly), wdvRate: a.terms.wdvRate === null ? null : String(a.terms.wdvRate) };
      else {
        if (dec(a.bookValue).lt(s.residual)) throw badRequest(`Its book value is already ${money2(a.bookValue)}: the residual value can't be more than that.`);
        const next = financialYearRange(financialYearFor(a.charges.at(-1)!.fyStart, startMonth).startYear + 1, startMonth);
        basis = revisedBasis({ cost: s.cost, residual: s.residual, method: v.method, lifeYears: s.life, putToUse: v.putToUse }, next, a.bookValue, startMonth);
      }
    } else if (before.purchaseTxnId && (a.account.id !== v.accountId || s.cost.gt(dec(a.cost)))) {
      const [purchase] = await purchasesToAdd(tx, workspaceId, { transactionId: before.purchaseTxnId, accountId: a.account.id });
      if (a.account.id !== v.accountId) throw conflict(`${a.code} came from entry ${before.purchase?.number}, which booked it to ${a.account.name}. Alter that entry, or remove the asset and add it again.`);
      if (s.cost.minus(dec(a.cost)).gt(dec(purchase?.left ?? 0))) throw conflict(`Entry ${before.purchase?.number} doesn't have that much on ${a.account.name}.`);
    }
    const after = await tx.fixedAsset.update({
      where: { id },
      data: {
        name: v.name, ...(v.code ? { code: v.code } : {}), classKey: v.classKey, accountId: v.accountId, cost: money2(s.cost), purchaseDate: parseISODate(v.purchaseDate), putToUse: parseISODate(v.putToUse),
        method: v.method, lifeYears: s.life?.toFixed(2) ?? null, residual: money2(s.residual), slmYearly: basis.slmYearly === null ? null : money2(String(basis.slmYearly)), wdvRate: basis.wdvRate === null ? null : dec(String(basis.wdvRate)).toFixed(2),
        shifts: assetClass(v.classKey).shift ? Number(v.shifts ?? "1") : 1, openingDate: s.openingDate ? parseISODate(s.openingDate) : null, openingDepreciation: money2(s.openingDepreciation),
        taxRate: s.taxRate?.toFixed(2) ?? null, taxOpening: s.taxOpening ? money2(s.taxOpening) : null, location: v.location || null, serialNumber: v.serialNumber || null,
        supplier: v.supplier || null, billNumber: v.billNumber || null, note: v.note || null,
      },
    });
    const { charges: _c, account: _a, purchase: _p, disposal: _d, ...was } = before;
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "FIXED_ASSET", entityId: id, action: "UPDATED", before: was, after, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return after;
  });
}

/** Takes an asset entered by mistake out of the register. The books don't change. */
export async function removeAsset(ctx: ServiceCtx, id: string) {
  requireEdit(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM fixed_assets WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const row = await tx.fixedAsset.findFirst({ where: { id, workspaceId }, include: INCLUDE });
    if (!row) throw notFound("Asset not found.");
    const a = readAsset(row);
    if (a.disposal) throw conflict(`${a.code} was ${DISPOSAL_LABEL[a.disposal.kind].toLowerCase()}. It stays in the register for the year's statements.`);
    if (a.charges.length) throw conflict(`Depreciation is booked on ${a.code}. Reverse that depreciation first, or record the asset as sold or scrapped.`);
    await tx.fixedAsset.delete({ where: { id } });
    const { charges: _c, account: _a, purchase: _p, disposal: _d, ...was } = row;
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "FIXED_ASSET", entityId: id, action: "DELETED", before: was, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { code: a.code };
  });
}

export async function setDepreciationBasis(ctx: ServiceCtx, basis: Basis) {
  requireEdit(ctx);
  const workspaceId = ctx.workspace.id;
  const before = await depreciationBasis(prisma, workspaceId);
  if (before === basis) return;
  await prisma.$transaction(async (tx) => {
    await tx.workspaceSettings.update({ where: { workspaceId }, data: { depreciationBasis: basis } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "WORKSPACE", entityId: workspaceId, action: "DEPRECIATION_BASIS_CHANGED", before: { depreciationBasis: before }, after: { depreciationBasis: basis }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  });
}

// ───────────────────────────── Selling and scrapping ─────────────────────────────

export const disposalInput = z.object({
  kind: z.enum(["SOLD", "SCRAPPED", "LOST"]), date: day, proceeds: blank(amount),
  /** The bank or cash account paid into, or the income ledger a sales invoice for it was booked to. */
  accountId: z.string().optional(), note: text(200),
});

/** What selling an asset on a day does to the books: depreciation up to that day, then the profit or loss on what is left. */
export function disposalFigures(a: Asset, date: string, proceeds: Decimal, startMonth: number) {
  const fy = fyOf(date, startMonth);
  const opening = valueAt(a, fy);
  const depreciation = dec(yearCharge(a.terms, fy, opening, startMonth, date).amount);
  const bookValue = opening.minus(depreciation);
  return { fy, opening, depreciation, bookValue, result: proceeds.minus(bookValue) };
}

export async function disposeAsset(ctx: ServiceCtx, id: string, raw: z.input<typeof disposalInput>) {
  requireEdit(ctx);
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Selling or scrapping an asset needs permission to create transactions.");
  const v = disposalInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const startMonth = ctx.workspace.fyStartMonth;
  const proceeds = dec(v.proceeds || "0");
  if (v.kind === "SOLD" && !proceeds.gt(0)) throw badRequest("Enter what it was sold for, or choose scrapped.");
  if (v.date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The date is in the future.");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM fixed_assets WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const row = await tx.fixedAsset.findFirst({ where: { id, workspaceId }, include: INCLUDE });
    if (!row) throw notFound("Asset not found.");
    const a = readAsset(row);
    if (a.disposal) throw conflict(`${a.code} has already left the business.`);
    if (v.date < a.purchaseDate) throw badRequest(`${a.code} was bought on ${formatDate(a.purchaseDate)}. It can't leave before that.`);
    let into = null;
    if (proceeds.gt(0)) {
      into = await tx.account.findFirst({ where: { id: v.accountId ?? "", workspaceId, isActive: true } });
      if (!into || !(isMoneyAccount(into) || into.type === "INCOME")) throw badRequest("Choose the bank or cash account the money went into, or the income ledger its sales invoice was booked to.");
    }
    const basis = await depreciationBasis(tx, workspaceId);
    const f = disposalFigures(a, v.date, proceeds, startMonth);
    const label = `${a.name} (${a.code})`;
    const verb = v.kind === "SOLD" ? "sold" : v.kind === "SCRAPPED" ? "scrapped" : "lost or destroyed";
    type Line = { accountId: string; debit: string; credit: string; description: string };
    const lines: Line[] = [];
    if (basis === "ASSET") {
      if (a.openingDate && v.date <= a.openingDate) throw badRequest(`Depreciation is already in the register up to ${formatDate(a.openingDate)}. Use a later date.`);
      const later = a.charges.find((c) => c.fyStart >= f.fy.from);
      if (later) throw conflict(`Depreciation for ${financialYearFor(later.fyStart, startMonth).label} is already booked on ${a.code} (entry ${later.transaction.number}). Reverse it, record the sale, then book the year's depreciation again.`);
      const missing = unbookedBefore(a, f.fy, startMonth);
      if (missing) throw conflict(`Depreciation for ${missing} isn't booked on ${a.code} yet. Book it on the year-end page first.`);
      if (f.depreciation.gt(0)) {
        const ledger = await ensureLedger(tx, ctx, "DEPRECIATION", DEPRECIATION_LEDGER);
        lines.push({ accountId: ledger.id, debit: money2(f.depreciation), credit: "0", description: `Depreciation on ${label} up to ${formatDate(v.date)}` });
        lines.push({ accountId: a.account.id, debit: "0", credit: money2(f.depreciation), description: `Depreciation up to ${formatDate(v.date)}` });
      }
      if (into) lines.push({ accountId: into.id, debit: money2(proceeds), credit: "0", description: `${label} ${verb}` });
      if (f.result.lt(0)) lines.push({ accountId: (await ensureLedger(tx, ctx, "ASSET-LOSS", LOSS_LEDGER)).id, debit: money2(f.result.neg()), credit: "0", description: `Loss on ${label}` });
      if (f.bookValue.gt(0)) lines.push({ accountId: a.account.id, debit: "0", credit: money2(f.bookValue), description: `Book value of ${label}, ${verb}` });
      if (f.result.gt(0)) lines.push({ accountId: (await ensureLedger(tx, ctx, "ASSET-GAIN", GAIN_LEDGER)).id, debit: "0", credit: money2(f.result), description: `Profit on ${label}` });
    } else if (into) {
      // Depreciated ledger by ledger: what it sold for comes off the ledger, as it does in a tax block.
      lines.push({ accountId: into.id, debit: money2(proceeds), credit: "0", description: `${label} ${verb}` });
      lines.push({ accountId: a.account.id, debit: "0", credit: money2(proceeds), description: `Sale of ${label}` });
    }
    let txn = null;
    if (lines.length) {
      const total = money2(lines.reduce((s, l) => s.plus(dec(l.debit)), dec(0)));
      txn = await createTransaction(ctx, { type: "JOURNAL", date: v.date, description: `${label} ${verb}`, reference: a.code, notes: v.note || undefined, lines }, {
        db: tx, source: "MANUAL", intent: ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, total) ? "post" : "submit",
      });
      if (basis === "ASSET" && f.depreciation.gt(0)) await tx.fixedAssetCharge.create({ data: { workspaceId, assetId: id, fyStart: parseISODate(f.fy.from), amount: money2(f.depreciation), transactionId: txn.id } });
    }
    await tx.fixedAsset.update({ where: { id }, data: { disposalKind: v.kind, disposedOn: parseISODate(v.date), proceeds: money2(proceeds), disposalTxnId: txn?.id ?? null } });
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "FIXED_ASSET", entityId: id, transactionId: txn?.id, action: "ASSET_DISPOSED", reason: v.note || undefined,
      after: { asset: label, how: DISPOSAL_LABEL[v.kind], date: v.date, proceeds: formatMoney(proceeds, ctx.workspace.defaultCurrency, { decimals: true }), ...(basis === "ASSET" ? { depreciation: money2(f.depreciation), bookValue: money2(f.bookValue), [f.result.lt(0) ? "loss" : "profit"]: money2(f.result.abs()) } : {}) },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return { txn, code: a.code };
  }, { timeout: 30_000 });
}

/** Brings back an asset scrapped without an entry (one with an entry comes back when that entry is reversed). */
export async function undoDisposal(ctx: ServiceCtx, id: string) {
  requireEdit(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const row = await tx.fixedAsset.findFirst({ where: { id, workspaceId }, include: INCLUDE });
    if (!row) throw notFound("Asset not found.");
    const a = readAsset(row);
    if (!a.disposal) throw conflict(`${a.code} is still in the register.`);
    if (a.disposal.transaction) throw conflict(`Reverse entry ${a.disposal.transaction.number} to bring ${a.code} back.`);
    await tx.fixedAsset.update({ where: { id }, data: { disposalKind: null, disposedOn: null, proceeds: null } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "FIXED_ASSET", entityId: id, action: "ASSET_RESTORED", before: { how: DISPOSAL_LABEL[a.disposal.kind], date: a.disposal.date }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { code: a.code };
  });
}

// ───────────────────────────── Statements ─────────────────────────────

/** The years the register can report on, newest first: from its first year of depreciation to this one. */
export function registerYears(assets: Asset[], startMonth: number, today: string) {
  const now = financialYearFor(today, startMonth).startYear;
  const first = assets.length ? Math.min(now, ...assets.map((a) => firstYear(a, startMonth)).map((y) => financialYearFor(y.from, startMonth).startYear)) : now;
  return Array.from({ length: now - first + 1 }, (_, i) => financialYearRange(now - i, startMonth));
}

export type ScheduleRow = {
  name: string; assets: number;
  gross: { opening: string; additions: string; disposals: string; closing: string };
  depreciation: { opening: string; year: string; disposals: string; closing: string };
  net: { opening: string; closing: string };
};

/** The fixed asset note: cost, depreciation and net value of each ledger over a year. */
export async function assetSchedule(ctx: ServiceCtx, startYear: number) {
  requireView(ctx);
  const startMonth = ctx.workspace.fyStartMonth;
  const fy = financialYearRange(startYear, startMonth);
  const [assets, basis] = await Promise.all([loadAssets(prisma, ctx.workspace.id), depreciationBasis(prisma, ctx.workspace.id)]);
  const zero = () => ({ assets: 0, gOpen: dec(0), gAdd: dec(0), gOut: dec(0), dOpen: dec(0), dYear: dec(0), dOut: dec(0) });
  const groups = new Map<string, ReturnType<typeof zero>>();
  let estimated = 0;
  const differing: { code: string; name: string; life: string; schedule: number | null; residual: boolean }[] = [];
  for (const a of assets) {
    if (a.purchaseDate > fy.to || (a.disposal && a.disposal.date < fy.from)) continue;
    const g = groups.get(a.account.name) ?? zero();
    groups.set(a.account.name, g);
    const leaves = Boolean(a.disposal && a.disposal.date <= fy.to);
    if (!leaves) g.assets++;
    if (a.purchaseDate < fy.from) g.gOpen = g.gOpen.plus(dec(a.cost));
    else g.gAdd = g.gAdd.plus(dec(a.cost));
    const before = a.charges.filter((c) => c.fyStart < fy.from).reduce((s, c) => s.plus(dec(c.amount)), dec(a.openingDepreciation));
    const booked = chargeIn(a, fy);
    let year = booked.reduce((s, c) => s.plus(dec(c.amount)), dec(0));
    // Not booked yet: show what the year will carry.
    if (!booked.length && !leaves && firstYear(a, startMonth).from <= fy.from) {
      year = dec(yearCharge(a.terms, fy, valueAt(a, fy), startMonth).amount);
      if (year.gt(0)) estimated++;
    }
    g.dOpen = g.dOpen.plus(before);
    g.dYear = g.dYear.plus(year);
    if (leaves) {
      g.gOut = g.gOut.plus(dec(a.cost));
      g.dOut = g.dOut.plus(before).plus(year);
    }
    const standard = assetClass(a.classKey).life;
    const differs = a.terms.method !== "NONE" && standard !== null && !dec(a.terms.lifeYears ?? 0).eq(standard);
    const high = dec(a.terms.residual).gt(dec(a.cost).times("0.05").plus("0.01"));
    if (!leaves && (differs || high)) differing.push({ code: a.code, name: a.name, life: dec(a.terms.lifeYears ?? 0).toString(), schedule: differs ? standard : null, residual: high });
  }
  const row = (name: string, g: ReturnType<typeof zero>): ScheduleRow => {
    const gClose = g.gOpen.plus(g.gAdd).minus(g.gOut), dClose = g.dOpen.plus(g.dYear).minus(g.dOut);
    return {
      name, assets: g.assets,
      gross: { opening: money2(g.gOpen), additions: money2(g.gAdd), disposals: money2(g.gOut), closing: money2(gClose) },
      depreciation: { opening: money2(g.dOpen), year: money2(g.dYear), disposals: money2(g.dOut), closing: money2(dClose) },
      net: { opening: money2(g.gOpen.minus(g.dOpen)), closing: money2(gClose.minus(dClose)) },
    };
  };
  const total = [...groups.values()].reduce((t, g) => {
    for (const k of Object.keys(g) as (keyof typeof g)[]) (t as Record<string, unknown>)[k] = k === "assets" ? t.assets + g.assets : dec(t[k] as Decimal).plus(g[k] as Decimal);
    return t;
  }, zero());
  return { fy, basis, estimated, differing, years: registerYears(assets, startMonth, todayInTimeZone(ctx.workspace.timeZone)), rows: [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([n, g]) => row(n, g)), total: row("Total", total) };
}

/** The blocks of assets for the income-tax return. */
export async function taxSchedule(ctx: ServiceCtx, startYear: number) {
  requireView(ctx);
  const startMonth = ctx.workspace.fyStartMonth;
  const assets = await loadAssets(prisma, ctx.workspace.id);
  const taxed = assets.filter((a) => a.taxRate !== null && dec(a.taxRate).gt(0));
  const input = taxed.map((a): TaxAsset => {
    const opening = a.openingDate !== null;
    const joins = opening ? fyOf(addDays(a.openingDate!, 1), startMonth) : fyOf(a.putToUse, startMonth);
    return {
      rate: a.taxRate!, year: joins.startYear, opening, amount: opening ? a.taxOpening ?? a.cost : a.cost, half: !opening && usedUnderHalf(a.purchaseDate, a.putToUse, startMonth),
      leftYear: a.disposal ? fyOf(a.disposal.date, startMonth).startYear : null, proceeds: a.disposal?.proceeds ?? "0",
    };
  });
  const blocks = taxBlocks(input, startYear);
  const sum = (pick: (b: (typeof blocks)[number]) => string) => money2(blocks.reduce((s, b) => s.plus(dec(pick(b))), dec(0)));
  return {
    fy: financialYearRange(startYear, startMonth), blocks, years: registerYears(assets, startMonth, todayInTimeZone(ctx.workspace.timeZone)),
    withoutRate: assets.filter((a) => a.taxRate === null && !a.disposal && a.terms.method !== "NONE").map((a) => ({ id: a.id, code: a.code, name: a.name })),
    total: { opening: sum((b) => b.opening), additionsFull: sum((b) => b.additionsFull), additionsHalf: sum((b) => b.additionsHalf), sales: sum((b) => b.sales), depreciation: sum((b) => b.depreciation), closing: sum((b) => b.closing) },
  };
}
