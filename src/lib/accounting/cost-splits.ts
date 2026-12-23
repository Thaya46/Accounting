/**
 * Projects and cost centres. A voucher can belong to one as a whole (TransactionDimension), and any income or
 * expense ledger on it can be split over several (TransactionCostSplit), as Tally's cost centre allocations.
 * What isn't split follows the voucher's own project or cost centre, or shows as "Not assigned".
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { ServiceCtx, VersionChange } from "./transactions";

export const COST_KINDS = ["Project", "Cost centre"] as const;
export type CostKind = (typeof COST_KINDS)[number];
export const isCostKind = (k: unknown): k is CostKind => k === "Project" || k === "Cost centre";

/** Anyone who posts vouchers, or manages the workspace, says what they belong to. */
export const canAssignCosts = (ctx: WorkspaceContext) => ctx.permissions.has("TRANSACTION_POST") || ctx.permissions.has("SETTINGS_MANAGE");

// ───────────────────────────── The report ─────────────────────────────

/** Income and expenses of a period by project or cost centre and ledger. A null id is what isn't assigned. */
export type CostRow = { dimensionId: string | null; accountId: string; account: string; type: "INCOME" | "EXPENSE"; amount: string };

/** Each income and expense ledger's total on each voucher in the period, shared over its projects or cost centres. A reversal takes its shares back on its own date. */
const shared = (workspaceId: string, kind: CostKind, from: Date, to: Date) => Prisma.sql`
  base AS (
    SELECT t.id AS tid, j.id AS jid, j.date AS date, l."accountId" AS aid, a.name AS account, a.type::text AS type, coalesce(t."reversalEntryId" = j.id, false) AS rev, sum(l.debit - l.credit) AS net
    FROM journal_lines l JOIN journal_entries j ON j.id = l."journalEntryId" JOIN accounts a ON a.id = l."accountId"
    LEFT JOIN transactions t ON t."workspaceId" = j."workspaceId" AND (t."journalEntryId" = j.id OR t."reversalEntryId" = j.id)
    WHERE j."workspaceId" = ${workspaceId} AND j.date BETWEEN ${from} AND ${to} AND a.type IN ('INCOME','EXPENSE')
    GROUP BY t.id, j.id, j.date, l."accountId", a.name, a.type
  ), part AS (
    SELECT b.tid, b.jid, b.date, b.aid, b.account, b.type, s."dimensionId" AS dim, CASE WHEN b.rev THEN -s.amount ELSE s.amount END AS net
    FROM base b JOIN transaction_cost_splits s ON s."transactionId" = b.tid AND s."accountId" = b.aid AND s.kind = ${kind}
  ), shares AS (
    SELECT * FROM part
    UNION ALL
    SELECT b.tid, b.jid, b.date, b.aid, b.account, b.type, td."dimensionId", b.net - coalesce((SELECT sum(p.net) FROM part p WHERE p.jid = b.jid AND p.aid = b.aid), 0)
    FROM base b LEFT JOIN transaction_dimensions td ON td."transactionId" = b.tid AND td.kind = ${kind}
  )`;

export async function costTotals(workspaceId: string, kind: CostKind, from: Date, to: Date): Promise<CostRow[]> {
  return prisma.$queryRaw<CostRow[]>`WITH ${shared(workspaceId, kind, from, to)}
    SELECT dim AS "dimensionId", aid AS "accountId", account, type, sum(CASE WHEN type = 'INCOME' THEN -net ELSE net END)::text AS amount
    FROM shares GROUP BY dim, aid, account, type HAVING sum(net) <> 0 ORDER BY type DESC, account`;
}

export type CostVoucher = { transactionId: string; number: number; date: Date; description: string; income: string; expenses: string };
/** The vouchers behind one project or cost centre's total (null: what isn't assigned), newest first. */
export async function costVouchers(workspaceId: string, kind: CostKind, dimensionId: string | null, from: Date, to: Date, take = 200): Promise<CostVoucher[]> {
  return prisma.$queryRaw<CostVoucher[]>`WITH ${shared(workspaceId, kind, from, to)}
    SELECT t.id AS "transactionId", t.number, s.date, t.description,
      sum(CASE WHEN s.type = 'INCOME' THEN -s.net ELSE 0 END)::text AS income, sum(CASE WHEN s.type = 'EXPENSE' THEN s.net ELSE 0 END)::text AS expenses
    FROM shares s JOIN transactions t ON t.id = s.tid
    WHERE s.net <> 0 AND s.dim IS NOT DISTINCT FROM ${dimensionId}
    GROUP BY t.id, t.number, s.date, t.description ORDER BY s.date DESC, t.number DESC LIMIT ${take}`;
}

// ───────────────────────────── One voucher ─────────────────────────────

/** An income or expense ledger on a voucher, with its net amount there. */
export type CostLedger = { accountId: string; name: string; type: "INCOME" | "EXPENSE"; amount: string };
export type CostAssignment = {
  ledgers: CostLedger[];
  dimensions: { id: string; kind: CostKind; name: string }[];
  /** The whole voucher's project and cost centre. */
  tags: Partial<Record<CostKind, string>>;
  splits: { accountId: string; kind: CostKind; dimensionId: string; amount: string }[];
};

const netByAccount = (lines: { accountId: string; debit: Prisma.Decimal | string; credit: Prisma.Decimal | string }[]) => {
  const m = new Map<string, Decimal>();
  for (const l of lines) m.set(l.accountId, (m.get(l.accountId) ?? dec(0)).plus(dec(l.debit)).minus(dec(l.credit)));
  return m;
};

/** What a voucher belongs to now, and what can be split. Null without an entry in the books, or projects to choose. */
export async function loadCostAssignment(workspaceId: string, transactionId: string): Promise<CostAssignment | null> {
  const dimensions = await prisma.reportingDimension.findMany({ where: { workspaceId }, select: { id: true, kind: true, name: true }, orderBy: [{ kind: "asc" }, { name: "asc" }] });
  if (!dimensions.length) return null;
  const t = await prisma.transaction.findFirst({
    where: { id: transactionId, workspaceId, journalEntryId: { not: null } },
    select: {
      journalEntry: { select: { lines: { where: { account: { type: { in: ["INCOME", "EXPENSE"] } } }, orderBy: { lineNo: "asc" }, select: { accountId: true, debit: true, credit: true, account: { select: { name: true, type: true } } } } } },
      reportingDimensions: true, costSplits: true,
    },
  });
  if (!t?.journalEntry) return null;
  const net = netByAccount(t.journalEntry.lines);
  const ledgers = [...net].filter(([, n]) => !n.isZero()).map(([accountId, n]) => {
    const a = t.journalEntry!.lines.find((l) => l.accountId === accountId)!.account;
    return { accountId, name: a.name, type: a.type as "INCOME" | "EXPENSE", amount: money2(n.abs()) };
  });
  if (!ledgers.length) return null;
  return {
    ledgers,
    dimensions: dimensions.filter((d): d is typeof d & { kind: CostKind } => isCostKind(d.kind)),
    tags: Object.fromEntries(t.reportingDimensions.map((d) => [d.kind, d.dimensionId])),
    splits: t.costSplits.filter((s): s is typeof s & { kind: CostKind } => isCostKind(s.kind)).map((s) => ({ accountId: s.accountId, kind: s.kind, dimensionId: s.dimensionId, amount: money2(dec(s.amount).abs()) })),
  };
}

const share = z.object({ accountId: z.string().min(1), dimensionId: z.string().min(1), amount: z.string().regex(/^\d{1,14}(\.\d{1,2})?$/).refine((v) => dec(v).gt(0)) });
export const costSplitInput = z.object({ kind: z.enum(COST_KINDS), whole: z.string().nullable(), splits: z.array(share).max(200) });

/** Sets one kind (projects or cost centres) of a voucher: what the whole belongs to, and any ledger split over several. */
export async function saveCostAssignment(ctx: ServiceCtx, transactionId: string, raw: z.input<typeof costSplitInput>) {
  if (!canAssignCosts(ctx)) throw forbidden("Assigning projects and cost centres needs permission to post vouchers.");
  const parsed = costSplitInput.safeParse(raw);
  if (!parsed.success) throw badRequest("Give each split a ledger, a project or cost centre, and an amount above zero.");
  const { kind, whole, splits } = parsed.data;
  const label = kind.toLowerCase();
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM transactions WHERE id = ${transactionId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const t = await tx.transaction.findFirst({
      where: { id: transactionId, workspaceId },
      include: { journalEntry: { include: { lines: { include: { account: { select: { name: true, type: true } } } } } }, reportingDimensions: { where: { kind } }, costSplits: { where: { kind } } },
    });
    if (!t || (t.createdById !== ctx.user.id && !ctx.permissions.has("TRANSACTION_VIEW"))) throw notFound("Transaction not found.");
    if (!t.journalEntry) throw conflict("Post the voucher first: only what is in the books can be assigned.");
    const names = new Map((await tx.reportingDimension.findMany({ where: { workspaceId, kind }, select: { id: true, name: true } })).map((d) => [d.id, d.name]));
    if ((whole && !names.has(whole)) || splits.some((s) => !names.has(s.dimensionId))) throw badRequest(`Choose a ${label} from the list.`);
    const net = netByAccount(t.journalEntry.lines);
    const ledger = new Map(t.journalEntry.lines.filter((l) => l.account.type === "INCOME" || l.account.type === "EXPENSE").map((l) => [l.accountId, l.account.name]));
    const rows = new Map<string, { accountId: string; dimensionId: string; amount: Decimal }>();
    for (const s of splits) {
      const key = `${s.accountId}|${s.dimensionId}`;
      rows.set(key, { accountId: s.accountId, dimensionId: s.dimensionId, amount: (rows.get(key)?.amount ?? dec(0)).plus(s.amount) });
    }
    for (const accountId of new Set([...rows.values()].map((r) => r.accountId))) {
      const total = net.get(accountId);
      if (!ledger.has(accountId) || !total || total.isZero()) throw badRequest("Split the income and expense ledgers on this voucher only.");
      const split = [...rows.values()].filter((r) => r.accountId === accountId).reduce((s, r) => s.plus(r.amount), dec(0));
      if (split.gt(total.abs())) throw badRequest(`${ledger.get(accountId)}: ${money2(split)} is split, but this voucher has only ${money2(total.abs())} on it.`);
    }
    const text = (tag: string | null | undefined, list: { accountId: string; dimensionId: string; amount: Decimal | Prisma.Decimal }[]) => ({
      kind, whole: tag ? (names.get(tag) ?? null) : null,
      split: list.map((r) => `${ledger.get(r.accountId) ?? "Ledger"}: ${names.get(r.dimensionId) ?? "?"} ${money2(dec(r.amount).abs())}`).sort(),
    });
    const before = text(t.reportingDimensions[0]?.dimensionId, t.costSplits);
    const after = text(whole, [...rows.values()]);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    await tx.transactionCostSplit.deleteMany({ where: { transactionId, kind } });
    await tx.transactionDimension.deleteMany({ where: { transactionId, kind } });
    if (whole) await tx.transactionDimension.create({ data: { transactionId, kind, dimensionId: whole } });
    if (rows.size) await tx.transactionCostSplit.createMany({ data: [...rows.values()].map((r) => ({ workspaceId, transactionId, kind, accountId: r.accountId, dimensionId: r.dimensionId, amount: money2(net.get(r.accountId)!.lt(0) ? r.amount.neg() : r.amount) })) });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TRANSACTION", entityId: transactionId, transactionId, action: "COST_CENTRES_ASSIGNED", before, after, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** Shares `parts` (which came to `from`) out of `to` in the same proportions, to the paisa; a full split stays full. */
export function rescale(parts: Decimal[], from: Decimal, to: Decimal): Decimal[] {
  const full = parts.reduce((s, p) => s.plus(p), dec(0)).eq(from);
  const out = parts.map((p) => dec(money2(p.times(to).div(from))));
  if (full && out.length) {
    const gap = to.minus(out.reduce((s, p) => s.plus(p), dec(0)));
    const largest = out.reduce((best, p, i) => (p.abs().gt(out[best].abs()) ? i : best), 0);
    out[largest] = out[largest].plus(gap);
  }
  return out;
}

type Lines = { accountId: string; debit: Prisma.Decimal | string; credit: Prisma.Decimal | string }[];
/**
 * An altered voucher keeps its splits: a ledger whose amount changed is shared in the same proportions, and one no
 * longer on the voucher (or on its other side) loses them. What changed goes into the voucher's history.
 */
export async function rescaleCostSplits(tx: Tx, workspaceId: string, transactionId: string, oldLines: Lines, newLines: Lines): Promise<VersionChange[]> {
  const splits = await tx.transactionCostSplit.findMany({ where: { workspaceId, transactionId }, include: { dimension: { select: { name: true } }, account: { select: { name: true } } }, orderBy: { id: "asc" } });
  if (!splits.length) return [];
  const was = netByAccount(oldLines), now = netByAccount(newLines);
  const changes: VersionChange[] = [];
  for (const key of new Set(splits.map((s) => `${s.kind}|${s.accountId}`))) {
    const mine = splits.filter((s) => `${s.kind}|${s.accountId}` === key);
    const { accountId, account, kind } = mine[0];
    const from = was.get(accountId) ?? dec(0), to = now.get(accountId) ?? dec(0);
    if (from.eq(to)) continue;
    const text = (amounts: Decimal[]) => mine.map((s, i) => `${s.dimension.name} ${money2(amounts[i].abs())}`).join(", ");
    const label = `${account.name} by ${kind.toLowerCase()}`;
    const old = mine.map((s) => dec(s.amount));
    const next = to.isZero() || from.isZero() || to.isNegative() !== from.isNegative() ? null : rescale(old, from, to);
    if (!next) await tx.transactionCostSplit.deleteMany({ where: { id: { in: mine.map((s) => s.id) } } });
    else for (const [i, s] of mine.entries()) {
      if (next[i].isZero()) await tx.transactionCostSplit.delete({ where: { id: s.id } });
      else await tx.transactionCostSplit.update({ where: { id: s.id }, data: { amount: money2(next[i]) } });
    }
    changes.push({ label, before: text(old), after: next ? text(next) : "No longer split" });
  }
  return changes;
}
