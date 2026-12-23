/** The Schedule III balance sheet and profit and loss with their notes, from the same figures as the usual statements. */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, forbidden } from "@/lib/errors";
import { addDays, financialYearFor, financialYearRange, isoDate, parseISODate } from "@/lib/dates";
import { Decimal, dec, money2 } from "@/lib/money";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { billTransaction, openBills } from "./bill-balances";
import { msmeCovered } from "./msme";
import { balanceSheet, profitAndLoss } from "./reports";
import { ageColumn, defaultHead, headsFor, isHead, PAYABLE_AGES, placeBalance, profitSteps, RECEIVABLE_AGES, type Head, type HeadTotals, type Party } from "./schedule-iii";
import { CLOSING_STOCK_ID } from "./stock-ids";
import type { ServiceCtx } from "./transactions";

type Ledger = { id: string; code: string; name: string; type: string; subtype: string | null; partyType: string | null; head: Head; chosen: boolean; usual: Head; msme: boolean };

/** Every ledger with the heading it goes under. */
export async function ledgerHeads(workspaceId: string): Promise<Ledger[]> {
  const [accounts, groups] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId }, select: { id: true, code: true, name: true, type: true, subtype: true, partyType: true, groupId: true, scheduleHead: true, msmeType: true, msmeActivity: true }, orderBy: [{ type: "asc" }, { name: "asc" }] }),
    prisma.accountGroup.findMany({ where: { workspaceId }, select: { id: true, name: true, parentGroupId: true } }),
  ]);
  const byId = new Map(groups.map((g) => [g.id, g]));
  const chain = (id: string | null) => {
    const out: string[] = [];
    for (let g = id ? byId.get(id) : undefined; g && out.length < 20; g = g.parentGroupId ? byId.get(g.parentGroupId) : undefined) out.push(g.name);
    return out;
  };
  return accounts.map((a) => {
    const usual = defaultHead({ type: a.type, subtype: a.subtype, code: a.code, name: a.name, partyType: a.partyType, groups: chain(a.groupId) });
    const chosen = isHead(a.scheduleHead) && headsFor(a.type).includes(a.scheduleHead) ? a.scheduleHead : null;
    return { id: a.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype, partyType: a.partyType, head: chosen ?? usual, chosen: chosen !== null, usual, msme: msmeCovered(a.msmeType, a.msmeActivity) };
  });
}

export type NoteLine = { key: string; name: string; amount: Decimal; /** A ledger that can be opened, rather than a worked-out line such as closing stock. */ ledger?: boolean; party?: Party };
export type AgeingRow = { label: string; ages: Decimal[]; /** Part of the balance no open bill accounts for: receipts and payments on account, entries without bills. */ loose: Decimal; total: Decimal };
type Year = { from: string; to: string; totals: HeadTotals; notes: Map<Head, NoteLine[]>; msmeDues: Decimal; steps: ReturnType<typeof profitSteps>; receivables: AgeingRow[]; payables: AgeingRow[]; balanced: boolean };

async function yearFigures(workspaceId: string, ledgers: Ledger[], from: string, to: string): Promise<Year> {
  const [bs, pl] = [await balanceSheet(workspaceId, to), await profitAndLoss(workspaceId, from, to)];
  const byId = new Map(ledgers.map((l) => [l.id, l]));
  const notes = new Map<Head, NoteLine[]>();
  const totals: HeadTotals = {};
  const put = (head: Head, line: NoteLine) => {
    if (line.amount.isZero()) return;
    notes.set(head, [...(notes.get(head) ?? []), line]);
    totals[head] = (totals[head] ?? new Decimal(0)).plus(line.amount);
  };
  const trade: { receivable: { ledger: Ledger; amount: Decimal }[]; payable: { ledger: Ledger; amount: Decimal }[] } = { receivable: [], payable: [] };
  for (const r of [...bs.assets, ...bs.liabilities, ...bs.equity]) {
    if (r.id === CLOSING_STOCK_ID) {
      put("INVENTORIES", { key: r.id, name: "Closing stock", amount: dec(r.amount) });
      continue;
    }
    const ledger = byId.get(r.id)!;
    const placed = placeBalance(ledger.head, dec(r.amount));
    put(placed.head, { key: r.id, name: placed.as ? `${r.name} (${placed.as})` : r.name, amount: placed.amount, ledger: true, party: ledger.partyType === "DEBTOR" ? { who: "customer", as: placed.as } : ledger.partyType === "CREDITOR" ? { who: "supplier", as: placed.as } : undefined });
    if (placed.head === "TRADE_RECEIVABLES") trade.receivable.push({ ledger, amount: placed.amount });
    if (placed.head === "TRADE_PAYABLES") trade.payable.push({ ledger, amount: placed.amount });
  }
  put("RESERVES", { key: "surplus", name: "Surplus in the statement of profit and loss", amount: dec(bs.currentEarnings) });

  for (const r of pl.income) {
    const head = byId.get(r.id)!.head;
    // Shown as a deduction further down, so income there is negative.
    put(head, { key: r.id, name: r.name, amount: head === "EXCEPTIONAL" || head === "EXTRAORDINARY" ? dec(r.amount).neg() : dec(r.amount), ledger: true });
  }
  for (const r of pl.expenses) put(byId.get(r.id)!.head, { key: r.id, name: r.name, amount: dec(r.amount), ledger: true });
  if (pl.stock) {
    put("INVENTORY_CHANGE", { key: "opening", name: "Stock at the beginning", amount: dec(pl.stock.opening) });
    put("INVENTORY_CHANGE", { key: "closing", name: "Less: stock at the end", amount: dec(pl.stock.closing).neg() });
  }

  const [receivables, payables] = [await ageing(workspaceId, "receivable", trade.receivable, to), await ageing(workspaceId, "payable", trade.payable, to)];
  return {
    from, to, totals, notes, steps: profitSteps(totals), receivables, payables, balanced: bs.balanced,
    msmeDues: trade.payable.filter((x) => x.ledger.msme).reduce((s, x) => s.plus(x.amount), new Decimal(0)),
  };
}

async function ageing(workspaceId: string, kind: "receivable" | "payable", parties: { ledger: Ledger; amount: Decimal }[], asOf: string): Promise<AgeingRow[]> {
  if (!parties.length) return [];
  const rows = await prisma.billAllocation.findMany({ where: { workspaceId, accountId: { in: parties.map((p) => p.ledger.id) } }, include: { transaction: billTransaction }, orderBy: { createdAt: "asc" } });
  const byAccount = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byAccount.get(r.accountId);
    if (list) list.push(r);
    else byAccount.set(r.accountId, [r]);
  }
  const columns = kind === "receivable" ? RECEIVABLE_AGES.length : PAYABLE_AGES.length;
  const blank = (label: string): AgeingRow => ({ label, ages: Array.from({ length: columns }, () => new Decimal(0)), loose: new Decimal(0), total: new Decimal(0) });
  const msme = blank("Micro and small enterprises");
  const all = blank(kind === "receivable" ? "Undisputed, considered good" : "Others");
  for (const { ledger, amount } of parties) {
    const row = kind === "payable" && ledger.msme ? msme : all;
    let billed = new Decimal(0);
    for (const b of openBills(byAccount.get(ledger.id) ?? [], parseISODate(asOf))) {
      const i = ageColumn(kind, isoDate(b.dueDate ?? b.date), asOf);
      row.ages[i] = row.ages[i].plus(b.pending);
      billed = billed.plus(b.pending);
    }
    row.loose = row.loose.plus(amount.minus(billed));
    row.total = row.total.plus(amount);
  }
  return kind === "payable" ? [msme, all] : [all];
}

/** The year asked for (this one so far, if it hasn't ended) beside the whole of the one before. */
export async function scheduleThree(ctx: WorkspaceContext, startYear: number | null, today: string) {
  const ws = ctx.workspace;
  const month = ws.fyStartMonth;
  const current = financialYearFor(today, month);
  const first = await prisma.journalEntry.findFirst({ where: { workspaceId: ws.id }, orderBy: { date: "asc" }, select: { date: true } });
  const earliest = Math.max(first ? financialYearFor(isoDate(first.date), month).startYear : current.startYear, current.startYear - 20);
  const years: number[] = [];
  for (let y = current.startYear; y >= Math.min(earliest, current.startYear); y--) years.push(y);
  const start = startYear !== null && years.includes(startYear) ? startYear : current.startYear;
  const range = financialYearRange(start, month);
  const before = financialYearRange(start - 1, month);
  const partYear = range.to > today;
  const ledgers = await ledgerHeads(ws.id);
  const now = await yearFigures(ws.id, ledgers, range.from, partYear ? today : range.to);
  const last = await yearFigures(ws.id, ledgers, before.from, addDays(range.from, -1));
  return { years: years.map((y) => ({ startYear: y, label: financialYearRange(y, month).label })), startYear: start, label: range.label, partYear, now, last, shareCount: ws.settings?.shareCount ? dec(ws.settings.shareCount) : null };
}
export type ScheduleThree = Awaited<ReturnType<typeof scheduleThree>>;

export const headingsInput = z.object({
  /** Ledger → heading, or "" for the usual one. */
  heads: z.record(z.string().max(64), z.string().max(24)),
  shareCount: z.string().trim().regex(/^(\d{1,18})?$/),
});

/** Puts ledgers under other headings than the usual ones, and sets the number of shares for the earnings per share. */
export async function saveHeadings(ctx: ServiceCtx, raw: z.input<typeof headingsInput>) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE") && !ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("Changing headings needs permission to manage accounts.");
  const parsed = headingsInput.safeParse(raw);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.path[0] === "shareCount" ? "Enter the number of shares as a whole number." : "Choose a heading from the list for each ledger.");
  const { heads, shareCount } = parsed.data;
  const workspaceId = ctx.workspace.id;
  const shares = shareCount && dec(shareCount).gt(0) ? shareCount : null;
  await prisma.$transaction(async (tx) => {
    const accounts = await tx.account.findMany({ where: { workspaceId, id: { in: Object.keys(heads) } }, select: { id: true, name: true, type: true, scheduleHead: true } });
    const changed: { ledger: string; before: string | null; after: string | null }[] = [];
    for (const a of accounts) {
      const next = heads[a.id] || null;
      if (next && !(isHead(next) && headsFor(a.type).includes(next))) throw badRequest(`${a.name} can't go under that heading.`);
      if (next === a.scheduleHead) continue;
      await tx.account.update({ where: { id: a.id }, data: { scheduleHead: next } });
      changed.push({ ledger: a.name, before: a.scheduleHead, after: next });
    }
    const settings = await tx.workspaceSettings.findUnique({ where: { workspaceId }, select: { shareCount: true } });
    const was = settings?.shareCount?.toString() ?? null;
    if (settings && was !== shares) await tx.workspaceSettings.update({ where: { workspaceId }, data: { shareCount: shares } });
    if (changed.length || was !== shares) await audit(tx, { workspaceId, actor: ctx.actor, entityType: "WORKSPACE", entityId: workspaceId, action: "SCHEDULE_HEADINGS_CHANGED", before: { shares: was, headings: changed.map((c) => `${c.ledger}: ${c.before ?? "usual"}`) }, after: { shares, headings: changed.map((c) => `${c.ledger}: ${c.after ?? "usual"}`) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** Earnings per share, or null when the number of shares isn't known. */
export const perShare = (profit: Decimal, shares: Decimal | null) => (shares && shares.gt(0) ? money2(profit.div(shares)) : null);
