import { prisma, type Tx } from "@/lib/db";
import type { TransactionStatus } from "@prisma/client";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { dec, Decimal, formatMoney, money2 } from "@/lib/money";
import { addDays, financialYearFor, financialYearRange, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { profitAndLoss } from "./reports";
import { stockForStatements, stockOnHand } from "./stock";
import { ensureLedger } from "./system-ledgers";
import { DEPRECIATION_LEDGER, depreciationBasis, loadAssets, yearRows } from "./fixed-assets";
import { assetBases, depreciationAt, splitByShares, suggestRate, type AssetBases } from "./year-end-rules";

const DEAD: TransactionStatus[] = ["REVERSED", "REJECTED"];
const UNPOSTED: TransactionStatus[] = ["DRAFT", "PENDING_APPROVAL", "APPROVED"];
const live = (t: { status: TransactionStatus } | null | undefined) => Boolean(t && !DEAD.includes(t.status));

const RETAINED = { name: "Retained Earnings", type: "EQUITY", subtype: "RETAINED_EARNINGS", groups: ["Reserves & Surplus", "Capital Account"], description: "Profit and loss carried forward from earlier years." } as const;

export type YearRange = { from: string; to: string; label: string; startYear: number };

/** The financial year starting in `startYear`, in the workspace's financial year. */
export function yearOf(ctx: { workspace: { fyStartMonth: number } }, startYear: number): YearRange {
  return financialYearRange(startYear, ctx.workspace.fyStartMonth);
}

/** Financial years from the first entry to the current one, newest first, with whether each is closed. */
export async function yearList(ctx: ServiceCtx) {
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [first, records] = await Promise.all([
    prisma.journalEntry.findFirst({ where: { workspaceId }, orderBy: { date: "asc" }, select: { date: true } }),
    prisma.yearEnd.findMany({ where: { workspaceId }, select: { fyStart: true, status: true } }),
  ]);
  const current = financialYearFor(today, ctx.workspace.fyStartMonth).startYear;
  const earliest = first ? financialYearFor(isoDate(first.date), ctx.workspace.fyStartMonth).startYear : current;
  const closed = new Map(records.map((r) => [isoDate(r.fyStart), r.status === "CLOSED"]));
  const years: (YearRange & { closed: boolean; ended: boolean })[] = [];
  for (let y = current; y >= Math.min(earliest, current - 1); y--) {
    const r = yearOf(ctx, y);
    years.push({ ...r, closed: closed.get(r.from) ?? false, ended: r.to < today });
  }
  return years;
}

/** The year to show first: the latest ended year that isn't closed, else the latest ended one. */
export function defaultYear(years: Awaited<ReturnType<typeof yearList>>) {
  return (years.find((y) => y.ended && !y.closed) ?? years.find((y) => y.ended) ?? years[0]).startYear;
}

export type CheckState = "ok" | "warn" | "block" | "info";
export type CheckItem = { key: string; label: string; state: CheckState; detail: string; href?: string };

type Bal = { id: string; code: string; name: string; type: string; subtype: string | null; partyType: string | null; isActive: boolean; balance: Decimal };

/** Natural balances (positive on the usual side) up to a day, per account. */
async function balancesTo(workspaceId: string, to: string): Promise<Bal[]> {
  const rows = await prisma.$queryRaw<{ id: string; code: string; name: string; type: string; subtype: string | null; partyType: string | null; isActive: boolean; debit: string; credit: string }[]>`
    SELECT a.id, a.code, a.name, a.type::text AS type, a.subtype, a."partyType", a."isActive",
      COALESCE(SUM(l.debit),0)::text AS debit, COALESCE(SUM(l.credit),0)::text AS credit
    FROM accounts a
    LEFT JOIN journal_lines l ON l."accountId" = a.id
      AND EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = l."journalEntryId" AND e.date <= ${to}::date)
    WHERE a."workspaceId" = ${workspaceId}
    GROUP BY a.id ORDER BY a.code`;
  return rows.map((r) => {
    const net = dec(r.debit).minus(dec(r.credit));
    const debitNormal = r.type === "ASSET" || r.type === "EXPENSE";
    return { id: r.id, code: r.code, name: r.name, type: r.type, subtype: r.subtype, partyType: r.partyType, isActive: r.isActive, balance: debitNormal ? net : net.neg() };
  });
}

export type DepreciationRow = { accountId: string; code: string; name: string; rate: string; suggested: boolean; bases: AssetBases; amount: string };

/** Each fixed asset ledger's bases for the year and the depreciation at its rate. */
async function depreciationRows(workspaceId: string, y: YearRange, skipTxn: string | null): Promise<DepreciationRow[]> {
  const assets = await prisma.account.findMany({ where: { workspaceId, type: "ASSET", subtype: "FIXED_ASSET" }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, isActive: true, depreciationRate: true } });
  if (!assets.length) return [];
  // Leave out the year's own depreciation, and depreciation that was reversed together with its reversal: they net to nothing.
  const lines = await prisma.$queryRaw<{ accountId: string; date: Date; debit: string; credit: string; type: string }[]>`
    SELECT l."accountId", e.date, l.debit::text AS debit, l.credit::text AS credit, e.type::text AS type
    FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
    WHERE l."workspaceId" = ${workspaceId} AND l."accountId" = ANY(${assets.map((a) => a.id)}) AND e.date <= ${y.to}::date
      AND NOT EXISTS (
        SELECT 1 FROM transactions t
        WHERE t."workspaceId" = ${workspaceId} AND (t."journalEntryId" = e.id OR t."reversalEntryId" = e.id)
          AND (t.id = ${skipTxn ?? ""} OR (t.status = 'REVERSED' AND t."isAdjustment" AND t.reference LIKE 'DEP/%'))
      )`;
  return assets
    .map((a) => {
      const own = lines.filter((l) => l.accountId === a.id);
      const bases = assetBases(own.map((l) => ({ date: isoDate(l.date), debit: l.debit, credit: l.credit, opening: l.type === "OPENING" })), y.from, y.to);
      const rate = a.depreciationRate ? a.depreciationRate.toString() : suggestRate(a.name);
      return { accountId: a.id, code: a.code, name: a.name, rate: dec(rate).toString(), suggested: !a.depreciationRate, bases, amount: depreciationAt(bases, rate), active: a.isActive };
    })
    .filter((r) => dec(r.bases.bookValue).gt(0) || dec(r.bases.disposals).gt(0))
    .map(({ active: _a, ...r }) => r);
}

async function record(workspaceId: string, y: YearRange) {
  return prisma.yearEnd.findUnique({
    where: { workspaceId_fyStart: { workspaceId, fyStart: parseISODate(y.from) } },
    include: {
      depreciation: { select: { id: true, number: true, status: true, amount: true } },
      transfer: { select: { id: true, number: true, status: true, amount: true } },
    },
  });
}

/** Everything the year-end page shows for one financial year. */
export async function yearEndView(ctx: ServiceCtx, startYear: number) {
  const workspaceId = ctx.workspace.id;
  const y = yearOf(ctx, startYear);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const rec = await record(workspaceId, y);
  const depreciationTxn = live(rec?.depreciation) ? rec!.depreciation : null;
  const transferTxn = live(rec?.transfer) ? rec!.transfer : null;
  const basis = await depreciationBasis(prisma, workspaceId);
  const [pnl, stock, balances, unposted, reconciliations, tdsOpen, onHand, depRows, settings, laterClosed, assetRows] = await Promise.all([
    profitAndLoss(workspaceId, y.from, y.to),
    stockForStatements(workspaceId, y.from, y.to),
    balancesTo(workspaceId, y.to),
    prisma.transaction.groupBy({ by: ["status"], where: { workspaceId, status: { in: UNPOSTED }, memo: false, date: { gte: parseISODate(y.from), lte: parseISODate(y.to) } }, _count: true }),
    prisma.reconciliation.groupBy({ by: ["accountId"], where: { workspaceId }, _max: { statementDate: true } }),
    prisma.tdsEntry.count({ where: { workspaceId, amount: { gt: 0 }, kind: { in: ["TDS", "TCS"] }, date: { gte: parseISODate(y.from), lte: parseISODate(y.to) }, transaction: { status: "POSTED" }, OR: [{ challanId: null }, { challan: { transaction: { status: { in: DEAD } } } }] } }),
    stockOnHand(workspaceId, y.to),
    basis === "LEDGER" ? depreciationRows(workspaceId, y, depreciationTxn?.id ?? null) : [],
    prisma.workspaceSettings.findUnique({ where: { workspaceId }, select: { closedThrough: true } }),
    prisma.yearEnd.findFirst({ where: { workspaceId, status: "CLOSED", fyStart: { gt: parseISODate(y.from) } }, select: { fyStart: true } }),
    basis === "ASSET" ? loadAssets(prisma, workspaceId).then((list) => yearRows(list, y, ctx.workspace.fyStartMonth)) : [],
  ]);

  const activeInYear = await prisma.journalLine.groupBy({ by: ["accountId"], where: { workspaceId, journalEntry: { date: { gte: parseISODate(y.from), lte: parseISODate(y.to) } } } });
  const usedInYear = new Set(activeInYear.map((r) => r.accountId));
  const lastReconciled = new Map(reconciliations.map((r) => [r.accountId, r._max.statementDate ? isoDate(r._max.statementDate) : null]));
  const unpostedCount = unposted.reduce((s, g) => s + g._count, 0);
  const banks = balances.filter((b) => b.subtype === "BANK" && usedInYear.has(b.id));
  const unreconciled = banks.filter((b) => (lastReconciled.get(b.id) ?? "") < y.to);
  const negativeCash = balances.filter((b) => b.subtype === "CASH" && b.balance.lt(0));
  const negativeStock = [...onHand.values()].filter((v) => v.total.lt(0)).length;
  const openingEquity = balances.filter((b) => b.subtype === "OPENING_EQUITY").reduce((s, b) => s.plus(b.balance), dec(0));
  // A customer or supplier ledger below zero on its own side: a customer you owe, or a supplier who owes you.
  const isParty = (b: Bal) => ["DEBTOR", "CREDITOR"].includes(b.partyType ?? "") || ["RECEIVABLE", "PAYABLE"].includes(b.subtype ?? "");
  const wrongSide = balances.filter((b) => isParty(b) && b.balance.lt(0));
  const depreciable = [...depRows, ...assetRows].filter((r) => dec(r.amount).gt(0));
  const range = `range=custom&from=${y.from}&to=${y.to}`;
  const cash = (v: Decimal | string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const base = `/w/${workspaceId}`;

  const checks: CheckItem[] = [
    unpostedCount
      ? { key: "unposted", label: "Entries not posted", state: "block", detail: `${unpostedCount} ${unpostedCount === 1 ? "entry" : "entries"} dated in the year ${unpostedCount === 1 ? "is" : "are"} still a draft or awaiting approval. Post, approve or delete ${unpostedCount === 1 ? "it" : "them"} before closing.`, href: `${base}/transactions?${range}&status=${unposted[0].status}` }
      : { key: "unposted", label: "Entries not posted", state: "ok", detail: "Every entry dated in the year is posted." },
    !banks.length
      ? { key: "bank", label: "Bank reconciliation", state: "info", detail: "No bank account was used in the year." }
      : unreconciled.length
        ? { key: "bank", label: "Bank reconciliation", state: "warn", detail: `${unreconciled.map((b) => b.name).join(", ")} ${unreconciled.length === 1 ? "isn't" : "aren't"} reconciled up to ${formatDate(y.to)}.`, href: `${base}/accounts/${unreconciled[0].id}` }
        : { key: "bank", label: "Bank reconciliation", state: "ok", detail: `Every bank account is reconciled up to ${formatDate(y.to)}.` },
    negativeCash.length
      ? { key: "cash", label: "Cash in hand", state: "warn", detail: `${negativeCash.map((b) => `${b.name} is ${cash(b.balance)}`).join(", ")} at the year end. Cash can't go below zero: an entry is missing or wrong.`, href: `${base}/accounts/${negativeCash[0].id}` }
      : { key: "cash", label: "Cash in hand", state: "ok", detail: "No cash account is below zero at the year end." },
    negativeStock
      ? { key: "stock", label: "Stock", state: "warn", detail: `${negativeStock} ${negativeStock === 1 ? "item has" : "items have"} less than nothing in stock at the year end, so the closing stock value is off. Check the bills and stock journals.`, href: `${base}/inventory` }
      : { key: "stock", label: "Stock", state: stock ? "ok" : "info", detail: stock ? `Closing stock is valued at ${cash(stock.closing)}.` : "No stock items are kept." },
    tdsOpen
      ? { key: "tds", label: "TDS and TCS", state: "warn", detail: `${tdsOpen} ${tdsOpen === 1 ? "deduction or collection" : "deductions and collections"} from the year ${tdsOpen === 1 ? "isn't" : "aren't"} deposited yet. Late deposits carry interest, and 30% of the expense is disallowed if the tax isn't paid by the income-tax return's due date.`, href: `${base}/tds` }
      : { key: "tds", label: "TDS and TCS", state: "ok", detail: "All TDS and TCS from the year is deposited." },
    depreciationTxn
      ? { key: "depreciation", label: "Depreciation", state: "ok", detail: `Booked: ${cash(depreciationTxn.amount)}.` }
      : depreciable.length
        ? { key: "depreciation", label: "Depreciation", state: "warn", detail: `Not booked yet on ${depreciable.length} fixed ${depreciable.length === 1 ? "asset" : "assets"}. See below.` }
        : { key: "depreciation", label: "Depreciation", state: "info", detail: "No fixed assets to depreciate." },
    !openingEquity.isZero()
      ? { key: "opening", label: "Opening balances", state: "warn", detail: `Opening Balance Equity holds ${cash(openingEquity)}: the opening balances don't agree. Move it to capital once you have checked them.`, href: `${base}/accounts` }
      : { key: "opening", label: "Opening balances", state: "ok", detail: "Opening balances agree." },
    wrongSide.length
      ? { key: "parties", label: "Customer and supplier balances", state: "info", detail: `${wrongSide.length} ${wrongSide.length === 1 ? "party is" : "parties are"} on the other side (a customer you owe, or a supplier who owes you): ${wrongSide.slice(0, 3).map((b) => b.name).join(", ")}${wrongSide.length > 3 ? "…" : ""}. Usually an advance or a missing bill.`, href: `${base}/reports/bills-receivable` }
      : { key: "parties", label: "Customer and supplier balances", state: "ok", detail: "No customer or supplier is on the wrong side." },
  ];

  // The year's profit moves to capital or reserves through Retained Earnings.
  const equity = balances.filter((b) => b.type === "EQUITY" && b.isActive);
  const targets = equity.filter((b) => !["RETAINED_EARNINGS", "OPENING_EQUITY", "DRAWINGS"].includes(b.subtype ?? ""));
  const drawings = equity.filter((b) => b.subtype === "DRAWINGS" && b.balance.lt(0)).map((b) => ({ id: b.id, name: b.name, amount: money2(b.balance.neg()) }));
  const profit = dec(pnl.netProfit);
  const transferStale = Boolean(transferTxn && rec?.transferAmount && !dec(rec.transferAmount).eq(profit));
  const ended = y.to < today;
  const closed = rec?.status === "CLOSED";
  const blockers = [
    !ended && `The year ends on ${formatDate(y.to)}. It can be closed from the next day.`,
    unpostedCount > 0 && "Post, approve or delete the entries that aren't posted yet.",
    transferStale && `The profit has changed since the transfer (${cash(rec!.transferAmount!)} transferred, ${cash(profit)} now). Reverse the transfer and post it again.`,
  ].filter((b): b is string => Boolean(b));

  return {
    year: y,
    today,
    profit: money2(profit),
    income: pnl.totalIncome,
    expenses: pnl.totalExpenses,
    stock: stock ? { opening: money2(stock.opening), closing: money2(stock.closing) } : null,
    checks,
    depreciation: { basis, rows: depRows, assets: assetRows, posted: depreciationTxn ? { id: depreciationTxn.id, number: depreciationTxn.number, amount: money2(depreciationTxn.amount), status: depreciationTxn.status } : null },
    transfer: {
      targets: targets.map((t) => ({ id: t.id, name: t.name, subtype: t.subtype, balance: money2(t.balance) })),
      drawings,
      posted: transferTxn ? { id: transferTxn.id, number: transferTxn.number, amount: money2(rec!.transferAmount ?? 0), status: transferTxn.status } : null,
      stale: transferStale,
    },
    status: {
      closed,
      ended,
      closedAt: rec?.closedAt ?? null,
      closedBy: rec?.closedByName ?? null,
      closedProfit: rec?.profit ? money2(rec.profit) : null,
      lockedThrough: settings?.closedThrough ? isoDate(settings.closedThrough) : null,
      laterClosed: laterClosed ? isoDate(laterClosed.fyStart) : null,
      blockers,
    },
  };
}

export type YearEndView = Awaited<ReturnType<typeof yearEndView>>;

function canDoYearEnd(ctx: ServiceCtx) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Year-end entries need permission to create transactions.");
}

async function lockedOut(tx: Tx, workspaceId: string, y: YearRange) {
  const s = await tx.workspaceSettings.findUnique({ where: { workspaceId }, select: { closedThrough: true } });
  if (s?.closedThrough && isoDate(s.closedThrough) >= y.to) throw conflict(`The period is closed through ${formatDate(isoDate(s.closedThrough))}. Reopen the year first.`);
}

/** The year's record, created if needed and locked, so two people posting at once can't both book it. */
async function lockRecord(tx: Tx, workspaceId: string, y: YearRange) {
  await tx.yearEnd.upsert({ where: { workspaceId_fyStart: { workspaceId, fyStart: parseISODate(y.from) } }, create: { workspaceId, fyStart: parseISODate(y.from), fyEnd: parseISODate(y.to) }, update: {} });
  const [rec] = await tx.$queryRaw<{ id: string; status: string; depreciationTxnId: string | null; transferTxnId: string | null }[]>`
    SELECT id, status, "depreciationTxnId", "transferTxnId" FROM year_ends WHERE "workspaceId" = ${workspaceId} AND "fyStart" = ${y.from}::date FOR UPDATE`;
  const liveTxn = async (id: string | null) => (id ? tx.transaction.findFirst({ where: { id, status: { notIn: DEAD } }, select: { number: true } }) : null);
  return { ...rec, depreciation: await liveTxn(rec.depreciationTxnId), transfer: await liveTxn(rec.transferTxnId) };
}

const cashOf = (ctx: ServiceCtx, v: Decimal | string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
const intentFor = (ctx: ServiceCtx, amount: string) => (ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, amount) ? "post" : "submit");

export const depreciationInput = z.object({
  rows: z.array(z.object({ accountId: z.string().min(1), rate: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$|^100$/), amount: z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/) })).min(1).max(200),
});

/** Posts the year's depreciation as one journal on the last day of the year, and keeps each asset's rate for next year. */
export async function postDepreciation(ctx: ServiceCtx, startYear: number, raw: z.input<typeof depreciationInput>) {
  canDoYearEnd(ctx);
  const v = depreciationInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const y = yearOf(ctx, startYear);
  if (y.from > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("That year hasn't started yet.");
  const rec = await record(workspaceId, y);
  if (live(rec?.depreciation)) throw conflict(`Depreciation for ${y.label} is already booked (entry ${rec!.depreciation!.number}). Reverse it first to book it again.`);
  const rows = await depreciationRows(workspaceId, y, null);
  const byId = new Map(rows.map((r) => [r.accountId, r]));
  const chosen = v.rows.map((r) => {
    const row = byId.get(r.accountId);
    if (!row) throw badRequest("One of the assets isn't a fixed asset ledger with a balance in this year. Reload the page.");
    if (dec(r.amount).gt(dec(row.bases.bookValue))) throw badRequest(`Depreciation on ${row.name} can't be more than its book value of ${row.bases.bookValue}.`);
    return { ...r, name: row.name };
  });
  const total = chosen.reduce((s, r) => s.plus(dec(r.amount)), dec(0));
  if (!total.gt(0)) throw badRequest("Enter the depreciation for at least one asset.");
  return prisma.$transaction(async (tx) => {
    await lockedOut(tx, workspaceId, y);
    const locked = await lockRecord(tx, workspaceId, y);
    if (locked.depreciation) throw conflict(`Depreciation for ${y.label} is already booked (entry ${locked.depreciation.number}). Reverse it first to book it again.`);
    for (const r of chosen) await tx.account.update({ where: { id: r.accountId }, data: { depreciationRate: r.rate } });
    const ledger = await ensureLedger(tx, ctx, "DEPRECIATION", DEPRECIATION_LEDGER);
    const lines = [
      { accountId: ledger.id, debit: money2(total), credit: "0", description: `Depreciation for ${y.label}` },
      ...chosen.filter((r) => dec(r.amount).gt(0)).map((r) => ({ accountId: r.accountId, debit: "0", credit: money2(r.amount), description: `Depreciation @ ${dec(r.rate).toString()}% on ${r.name}` })),
    ];
    const txn = await createTransaction(ctx, { type: "JOURNAL", date: y.to, description: `Depreciation for ${y.label}`, reference: `DEP/${y.label.replace("FY ", "")}`, lines, isAdjustment: true }, {
      db: tx, source: "MANUAL", intent: intentFor(ctx, money2(total)),
    });
    await tx.yearEnd.update({ where: { id: locked.id }, data: { depreciationTxnId: txn.id } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "YEAR_END", entityId: y.from, transactionId: txn.id, action: "DEPRECIATION_BOOKED", after: { year: y.label, total: cashOf(ctx, total), assets: chosen.filter((r) => dec(r.amount).gt(0)).map((r) => `${r.name} @ ${dec(r.rate).toString()}%: ${cashOf(ctx, r.amount)}`).join("; ") }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return txn;
  }, { timeout: 30000 });
}

export const assetDepreciationInput = z.object({
  rows: z.array(z.object({ assetId: z.string().min(1), amount: z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/) })).min(1).max(5000),
});

/** The same, asset by asset from the register: one journal that credits each ledger with the depreciation of its assets. */
export async function postAssetDepreciation(ctx: ServiceCtx, startYear: number, raw: z.input<typeof assetDepreciationInput>) {
  canDoYearEnd(ctx);
  const v = assetDepreciationInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const y = yearOf(ctx, startYear);
  if (y.from > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("That year hasn't started yet.");
  return prisma.$transaction(async (tx) => {
    await lockedOut(tx, workspaceId, y);
    const locked = await lockRecord(tx, workspaceId, y);
    if (locked.depreciation) throw conflict(`Depreciation for ${y.label} is already booked (entry ${locked.depreciation.number}). Reverse it first to book it again.`);
    if ((await depreciationBasis(tx, workspaceId)) !== "ASSET") throw conflict("Depreciation is worked out ledger by ledger now. Reload the page.");
    // Nobody may sell or change one of these while its depreciation is being booked.
    await tx.$queryRaw`SELECT id FROM fixed_assets WHERE "workspaceId" = ${workspaceId} ORDER BY id FOR UPDATE`;
    const rows = new Map(yearRows(await loadAssets(tx, workspaceId), y, ctx.workspace.fyStartMonth).map((r) => [r.assetId, r]));
    if (new Set(v.rows.map((r) => r.assetId)).size !== v.rows.length || v.rows.length !== rows.size) throw conflict("The register has changed since the page was opened. Reload it and check the figures.");
    const chosen = v.rows.map((r) => {
      const row = rows.get(r.assetId);
      if (!row) throw conflict("The register has changed since the page was opened. Reload it and check the figures.");
      if (row.missing) throw conflict(`Depreciation for ${row.missing} isn't on ${row.code} yet. Book that year first; if it was booked before the asset was in the register, enter it on the asset as depreciation so far.`);
      if (dec(r.amount).gt(dec(row.limit))) throw badRequest(`Depreciation on ${row.code} can't be more than the ${row.limit} left above its residual value.`);
      return { ...row, amount: money2(r.amount) };
    });
    const total = chosen.reduce((s, r) => s.plus(dec(r.amount)), dec(0));
    if (!total.gt(0)) throw badRequest("Enter the depreciation for at least one asset.");
    const byLedger = new Map<string, { name: string; amount: Decimal; count: number }>();
    for (const r of chosen) {
      if (!dec(r.amount).gt(0)) continue;
      const l = byLedger.get(r.accountId) ?? { name: r.ledger, amount: dec(0), count: 0 };
      byLedger.set(r.accountId, { name: r.ledger, amount: l.amount.plus(dec(r.amount)), count: l.count + 1 });
    }
    const ledger = await ensureLedger(tx, ctx, "DEPRECIATION", DEPRECIATION_LEDGER);
    const lines = [
      { accountId: ledger.id, debit: money2(total), credit: "0", description: `Depreciation for ${y.label}` },
      ...[...byLedger].map(([accountId, l]) => ({ accountId, debit: "0", credit: money2(l.amount), description: `Depreciation on ${l.count} ${l.count === 1 ? "asset" : "assets"} in ${l.name}` })),
    ];
    const txn = await createTransaction(ctx, { type: "JOURNAL", date: y.to, description: `Depreciation for ${y.label}`, reference: `DEP/${y.label.replace("FY ", "")}`, lines, isAdjustment: true }, {
      db: tx, source: "MANUAL", intent: intentFor(ctx, money2(total)),
    });
    // Assets given nothing are recorded too, so the year counts as done for them.
    await tx.fixedAssetCharge.createMany({ data: chosen.map((r) => ({ workspaceId, assetId: r.assetId, fyStart: parseISODate(y.from), amount: r.amount, transactionId: txn.id })) });
    await tx.yearEnd.update({ where: { id: locked.id }, data: { depreciationTxnId: txn.id } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "YEAR_END", entityId: y.from, transactionId: txn.id, action: "DEPRECIATION_BOOKED", after: { year: y.label, total: cashOf(ctx, total), assets: chosen.filter((r) => dec(r.amount).gt(0)).slice(0, 100).map((r) => `${r.code} ${r.name}: ${cashOf(ctx, r.amount)}`) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return txn;
  }, { timeout: 30000 });
}

export const transferInput = z.object({
  shares: z.array(z.object({ accountId: z.string().min(1), percent: z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/) })).max(20),
  drawings: z.array(z.object({ accountId: z.string().min(1), capitalId: z.string().min(1) })).max(20).default([]),
});

/**
 * Moves the year's profit (or loss) from Retained Earnings to capital or reserve accounts in the
 * given shares, and closes drawings into capital, in one journal on the last day of the year.
 */
export async function postTransfer(ctx: ServiceCtx, startYear: number, raw: z.input<typeof transferInput>) {
  canDoYearEnd(ctx);
  const v = transferInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const y = yearOf(ctx, startYear);
  if (y.to >= todayInTimeZone(ctx.workspace.timeZone)) throw badRequest(`The profit for ${y.label} can be transferred once the year has ended.`);
  const rec = await record(workspaceId, y);
  if (live(rec?.transfer)) throw conflict(`The profit for ${y.label} was already transferred (entry ${rec!.transfer!.number}). Reverse it first to transfer it again.`);
  const shares = v.shares.filter((s) => dec(s.percent).gt(0));
  if (new Set(shares.map((s) => s.accountId)).size !== shares.length) throw badRequest("Choose each account only once.");
  const [pnl, balances] = await Promise.all([profitAndLoss(workspaceId, y.from, y.to), balancesTo(workspaceId, y.to)]);
  const profit = dec(pnl.netProfit);
  const byId = new Map(balances.map((b) => [b.id, b]));
  const isTarget = (id: string) => {
    const b = byId.get(id);
    return Boolean(b && b.type === "EQUITY" && b.isActive && !["RETAINED_EARNINGS", "OPENING_EQUITY", "DRAWINGS"].includes(b.subtype ?? ""));
  };
  if (!profit.isZero()) {
    if (!shares.length) throw badRequest("Choose the capital or reserve accounts the profit goes to.");
    if (!shares.every((s) => isTarget(s.accountId))) throw badRequest("Profit can go only to active capital or reserve accounts.");
    if (!shares.reduce((s, x) => s.plus(dec(x.percent)), dec(0)).eq(100)) throw badRequest("The shares must add up to 100%.");
  }
  const drawings = v.drawings.map((d) => {
    const b = byId.get(d.accountId);
    if (!b || b.subtype !== "DRAWINGS") throw badRequest("Choose drawings accounts to close.");
    if (!isTarget(d.capitalId)) throw badRequest(`Choose the capital account ${b.name} closes into.`);
    return { ...d, name: b.name, amount: b.balance.neg() };
  }).filter((d) => d.amount.gt(0));
  if (profit.isZero() && !drawings.length) throw badRequest("There is no profit or drawings to transfer.");

  return prisma.$transaction(async (tx) => {
    await lockedOut(tx, workspaceId, y);
    const locked = await lockRecord(tx, workspaceId, y);
    if (locked.transfer) throw conflict(`The profit for ${y.label} was already transferred (entry ${locked.transfer.number}). Reverse it first to transfer it again.`);
    const retained = await ensureLedger(tx, ctx, "RETAINED", RETAINED);
    const parts = profit.isZero() ? [] : splitByShares(profit.abs(), shares.map((s) => s.percent));
    const gain = profit.gt(0);
    type Line = { accountId: string; debit: string; credit: string; description: string };
    const lines: Line[] = [];
    if (!profit.isZero()) {
      lines.push({ accountId: retained.id, debit: gain ? money2(profit) : "0", credit: gain ? "0" : money2(profit.abs()), description: `${gain ? "Profit" : "Loss"} for ${y.label}` });
      shares.forEach((s, i) => lines.push({ accountId: s.accountId, debit: gain ? "0" : parts[i], credit: gain ? parts[i] : "0", description: `${dec(s.percent).toString()}% share of the ${gain ? "profit" : "loss"} for ${y.label}` }));
    }
    for (const d of drawings) {
      lines.push({ accountId: d.capitalId, debit: money2(d.amount), credit: "0", description: `${d.name} closed into capital` });
      lines.push({ accountId: d.accountId, debit: "0", credit: money2(d.amount), description: `Drawings for ${y.label}` });
    }
    const size = lines.reduce((s, l) => s.plus(dec(l.debit)), dec(0));
    const txn = await createTransaction(ctx, { type: "JOURNAL", date: y.to, description: `${gain || profit.isZero() ? "Profit" : "Loss"} for ${y.label} transferred to capital`, reference: `P&L/${y.label.replace("FY ", "")}`, lines, isAdjustment: true }, {
      db: tx, source: "MANUAL", intent: intentFor(ctx, money2(size)),
    });
    await tx.yearEnd.update({ where: { id: locked.id }, data: { transferTxnId: txn.id, transferAmount: money2(profit) } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "YEAR_END", entityId: y.from, transactionId: txn.id, action: "PROFIT_TRANSFERRED", after: { year: y.label, [profit.lt(0) ? "loss" : "profit"]: cashOf(ctx, profit.abs()), shares: shares.map((s, i) => `${byId.get(s.accountId)?.name} ${dec(s.percent).toString()}%: ${cashOf(ctx, parts[i])}`).join("; ") || null, drawings: drawings.map((d) => `${d.name}: ${cashOf(ctx, d.amount)}`).join("; ") || null }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return txn;
  }, { timeout: 30000 });
}

/** Closes the year: checks it is ready, keeps its profit and closing stock, and locks the period through its last day. */
export async function closeYear(ctx: ServiceCtx, startYear: number, note: string) {
  if (!ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("Closing a year needs permission to manage workspace settings.");
  const workspaceId = ctx.workspace.id;
  const view = await yearEndView(ctx, startYear);
  const y = view.year;
  if (view.status.closed) throw conflict(`${y.label} is already closed.`);
  if (view.status.blockers.length) throw badRequest(view.status.blockers[0]);
  return prisma.$transaction(async (tx) => {
    const [settings] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId"=${workspaceId} FOR UPDATE`;
    const before = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
    const lockTo = before && before > y.to ? before : y.to;
    const unposted = await tx.transaction.count({ where: { workspaceId, status: { in: UNPOSTED }, memo: false, date: { gte: parseISODate(y.from), lte: parseISODate(y.to) } } });
    if (unposted) throw conflict("An entry in the year was added while you were closing it. Post or delete it, then close again.");
    await tx.workspaceSettings.update({ where: { workspaceId }, data: { closedThrough: parseISODate(lockTo) } });
    const closed = await tx.yearEnd.upsert({
      where: { workspaceId_fyStart: { workspaceId, fyStart: parseISODate(y.from) } },
      create: { workspaceId, fyStart: parseISODate(y.from), fyEnd: parseISODate(y.to), status: "CLOSED", profit: view.profit, closingStock: view.stock?.closing ?? null, lockBefore: before ? parseISODate(before) : null, closedAt: new Date(), closedById: ctx.actor.id, closedByName: ctx.actor.name },
      update: { status: "CLOSED", profit: view.profit, closingStock: view.stock?.closing ?? null, lockBefore: before ? parseISODate(before) : null, closedAt: new Date(), closedById: ctx.actor.id, closedByName: ctx.actor.name },
    });
    const reason = note.trim() || `${y.label} closed`;
    if (lockTo !== before) await audit(tx, { workspaceId, actor: ctx.actor, entityType: "WORKSPACE", entityId: workspaceId, action: "PERIOD_LOCK_CHANGED", reason, before: { closedThrough: before }, after: { closedThrough: lockTo } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "YEAR_END", entityId: y.from, action: "YEAR_CLOSED", reason, after: { year: y.label, profit: view.profit, closingStock: view.stock?.closing ?? null, lockedThrough: lockTo }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return closed;
  });
}

/** Reopens the latest closed year: the period lock goes back to where it was before, so its entries can be changed again. */
export async function reopenYear(ctx: ServiceCtx, startYear: number, reason: string) {
  if (!ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("Reopening a year needs permission to manage workspace settings.");
  if (!reason.trim()) throw badRequest("Give a reason for reopening the year. It is kept in the audit history.");
  if (reason.length > 500) throw badRequest("Keep the reason under 500 characters.");
  const workspaceId = ctx.workspace.id;
  const y = yearOf(ctx, startYear);
  return prisma.$transaction(async (tx) => {
    const rec = await tx.yearEnd.findUnique({ where: { workspaceId_fyStart: { workspaceId, fyStart: parseISODate(y.from) } } });
    if (rec?.status !== "CLOSED") throw conflict(`${y.label} isn't closed.`);
    const later = await tx.yearEnd.findFirst({ where: { workspaceId, status: "CLOSED", fyStart: { gt: rec.fyStart } }, orderBy: { fyStart: "desc" } });
    if (later) throw conflict(`Reopen ${financialYearFor(isoDate(later.fyStart), ctx.workspace.fyStartMonth).label} first: later years must be reopened before earlier ones.`);
    const [settings] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId"=${workspaceId} FOR UPDATE`;
    const current = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
    const earlier = rec.lockBefore ? isoDate(rec.lockBefore) : null;
    // Earlier years stay as locked as they were; this year opens in full.
    const lockTo = earlier ? (earlier < y.from ? earlier : addDays(y.from, -1)) : null;
    await tx.workspaceSettings.update({ where: { workspaceId }, data: { closedThrough: lockTo ? parseISODate(lockTo) : null } });
    await tx.yearEnd.update({ where: { id: rec.id }, data: { status: "OPEN", closedAt: null, closedById: null, closedByName: null } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "WORKSPACE", entityId: workspaceId, action: "PERIOD_LOCK_CHANGED", reason, before: { closedThrough: current }, after: { closedThrough: lockTo } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "YEAR_END", entityId: y.from, action: "YEAR_REOPENED", reason, before: { year: y.label, profit: rec.profit?.toString() ?? null }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { lockedThrough: lockTo };
  });
}
