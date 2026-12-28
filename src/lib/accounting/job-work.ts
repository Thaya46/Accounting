/**
 * Job work (CGST Act section 143, rule 45 and rule 55): goods sent to a job worker on a delivery challan
 * without GST, and received back as they were, or processed — with the inputs used up and any waste.
 *
 * Stock sent out stays ours: it moves into a godown kept for the job worker ("With <name>"), so the stock
 * summary shows it. Processed goods received back are costed like manufacturing: the inputs used up plus
 * the job charges. Inputs must come back within a year and capital goods within three; after that they
 * count as supplied to the job worker on the day they were sent.
 */
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate, parseISODate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import { nextDocumentNumber } from "./billing";
import { states } from "./gst-india";
import { godownQuantities } from "./stock-valuation";
import { loadMovements } from "./stock";

export const JOB_WORK = {
  challanPrefix: "JW",
  receiptPrefix: "JR",
  /** Years within which goods must come back (section 143(1)). */
  years: { INPUTS: 1, CAPITAL: 3 } as Record<GoodsType, number>,
};
export const GOODS_TYPES = ["INPUTS", "CAPITAL"] as const;
export type GoodsType = (typeof GOODS_TYPES)[number];
export const GOODS_LABEL: Record<GoodsType, string> = { INPUTS: "Inputs", CAPITAL: "Capital goods" };

const quantity = z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/, "quantity").refine((x) => dec(x).gt(0), "quantity");
const amount = z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "amount");
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "date");
const blank = <T extends z.ZodTypeAny>(s: T) => z.union([s, z.literal("")]).optional();

/** The day goods sent on `date` must be back by (a year for inputs, three for capital goods). */
export function dueBack(date: string, goodsType: GoodsType) {
  const [y, m, d] = date.split("-").map(Number);
  const due = new Date(Date.UTC(y + JOB_WORK.years[goodsType], m - 1, d));
  // 29 Feb plus a year is 1 Mar; the period ends the day before the anniversary.
  due.setUTCDate(due.getUTCDate() - 1);
  return isoDate(due);
}

function requireCreate(ctx: ServiceCtx) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Job work entries need permission to create transactions.");
}

async function closedThrough(tx: Tx, workspaceId: string) {
  const [s] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
  return s?.closedThrough ? isoDate(s.closedThrough) : null;
}

/** The godown that holds stock with a job worker, made the first time goods are sent to them. */
export async function jobWorkerGodown(tx: Tx, workspaceId: string, party: { id: string; name: string }) {
  const found = await tx.godown.findFirst({ where: { workspaceId, jobWorkerId: party.id } });
  if (found) return found.isActive ? found : tx.godown.update({ where: { id: found.id }, data: { isActive: true } });
  const base = `With ${party.name}`.slice(0, 74);
  for (let n = 1; n < 50; n++) {
    const name = n === 1 ? base : `${base} (${n})`;
    if (!(await tx.godown.findFirst({ where: { workspaceId, name }, select: { id: true } }))) {
      return tx.godown.create({ data: { workspaceId, name, jobWorkerId: party.id, address: "Stock at the job worker's premises" } });
    }
  }
  throw conflict("Couldn't name the job worker's godown. Rename a godown that starts with “With”.");
}

async function jobItems(tx: Tx, workspaceId: string, ids: string[], label: (i: number) => string) {
  const items = new Map((await tx.stockItem.findMany({ where: { workspaceId, id: { in: [...new Set(ids)] } } })).map((i) => [i.id, i]));
  return ids.map((id, n) => {
    const item = items.get(id);
    if (!item || !item.isActive) throw badRequest(`${label(n)}: choose an active stock item.`);
    if (item.batchWise) throw badRequest(`${label(n)}: ${item.name} is kept in batches, which job work doesn't track yet. Use a stock journal transfer instead.`);
    if (item.serialNumbers) throw badRequest(`${label(n)}: ${item.name} is kept by serial number, which job work doesn't track yet. Use a stock journal transfer instead.`);
    return item;
  });
}

// ───────────────────────────── Sending ─────────────────────────────

export const jobOutInput = z.object({
  party: z.string().min(1),
  date: day,
  goodsType: z.enum(GOODS_TYPES),
  registration: z.string().optional(),
  natureOfJob: z.string().trim().max(70).optional(),
  narration: z.string().trim().max(400).optional(),
  lines: z.array(z.object({ item: z.string().min(1), qty: quantity, from: z.string().min(1), value: amount.refine((x) => dec(x).gt(0), "value") })).min(1).max(100),
  requestId: z.string().uuid(),
});

/** Sends goods to a job worker on a numbered delivery challan (rule 55). No GST: it isn't a supply. */
export async function sendForJobWork(ctx: ServiceCtx, raw: z.input<typeof jobOutInput>) {
  requireCreate(ctx);
  const v = jobOutInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const date = isoDate(parseISODate(v.date));
  return prisma.$transaction(async (tx) => {
    const repeat = await tx.stockJournal.findUnique({ where: { requestId: v.requestId } });
    if (repeat) {
      if (repeat.workspaceId !== workspaceId) throw conflict("This form was already used. Reload the page.");
      return repeat;
    }
    const closed = await closedThrough(tx, workspaceId);
    if (closed && date <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}. Choose a later date.`);
    const party = await tx.account.findFirst({ where: { id: v.party, workspaceId, isActive: true, partyType: { not: null } } });
    if (!party) throw badRequest("Choose the job worker from your customers and suppliers.");
    const regs = await tx.gstRegistration.findMany({ where: { workspaceId }, select: { id: true } });
    const registration = v.registration ? regs.find((r) => r.id === v.registration)?.id : regs.length === 1 ? regs[0].id : undefined;
    if (v.registration && !registration) throw badRequest("Choose one of your GST registrations.");
    if (regs.length > 1 && !registration) throw badRequest("Choose the GST registration the challan is issued under.");

    const items = await jobItems(tx, workspaceId, v.lines.map((l) => l.item), (n) => `Line ${n + 1}`);
    const godowns = new Map((await tx.godown.findMany({ where: { workspaceId, isActive: true } })).map((g) => [g.id, g]));
    v.lines.forEach((l, n) => {
      const g = godowns.get(l.from);
      if (!g) throw badRequest(`Line ${n + 1}: choose an active godown to send from.`);
      if (g.jobWorkerId) throw badRequest(`Line ${n + 1}: ${g.name} is stock already with a job worker. Send from your own godown.`);
    });
    // Stock can't leave a godown that doesn't have it on that date.
    const need = new Map<string, Decimal>();
    v.lines.forEach((l) => need.set(`${l.item}|${l.from}`, dec(need.get(`${l.item}|${l.from}`)).plus(dec(l.qty))));
    const held = godownQuantities(await loadMovements(tx, workspaceId, { to: date }), date);
    for (const [key, qty] of need) {
      const [itemId, godownId] = key.split("|");
      const have = dec(held.get(itemId)?.get(godownId));
      if (qty.gt(have)) {
        const item = items.find((i) => i.id === itemId)!;
        throw conflict(`Only ${Decimal.max(have, 0).toString()} ${item.unit} of ${item.name} ${have.eq(1) ? "was" : "were"} in ${godowns.get(godownId)!.name} on ${formatDate(date)}.`);
      }
    }

    const worker = await jobWorkerGodown(tx, workspaceId, party);
    const taken = async (n: string) => Boolean(await tx.stockJournal.findFirst({ where: { workspaceId, number: n }, select: { id: true } }));
    const number = await nextDocumentNumber(tx, workspaceId, "JOB_WORK", date, ctx.workspace.fyStartMonth, JOB_WORK.challanPrefix, taken);
    const lines = v.lines.flatMap((l, n) => [
      { workspaceId, lineNo: 2 * n + 1, itemId: l.item, godownId: l.from, quantity: dec(l.qty).neg().toFixed(3), value: money2(l.value) },
      { workspaceId, lineNo: 2 * n + 2, itemId: l.item, godownId: worker.id, quantity: dec(l.qty).toFixed(3), value: money2(l.value) },
    ]);
    const journal = await tx.stockJournal.create({
      data: {
        workspaceId, number, date: parseISODate(date), kind: "JOB_OUT", partyId: party.id, goodsType: v.goodsType, gstRegistrationId: registration ?? null,
        natureOfJob: v.natureOfJob || null, narration: v.narration || null, requestId: v.requestId, createdById: ctx.actor.id!, createdByName: ctx.actor.name,
        lines: { create: lines },
      },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_JOURNAL", entityId: journal.id, action: "JOB_WORK_SENT", after: { number, date, party: party.name, goodsType: v.goodsType, lines: v.lines }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return journal;
  }, { maxWait: 10_000, timeout: 30_000 });
}

// ───────────────────────────── What's still out ─────────────────────────────

export type ChallanItem = { itemId: string; name: string; unit: string; hsn: string | null; gstRate: string; sent: Decimal; value: Decimal; back: Decimal; used: Decimal; waste: Decimal; left: Decimal };

/** Per challan sent, per item: sent, back as it was, used up in processing (and of that, waste), and still with the job worker. */
export async function challanBalances(db: Tx, workspaceId: string, challanIds: string[]) {
  const out = new Map<string, Map<string, ChallanItem>>();
  if (!challanIds.length) return out;
  const [sent, received] = await Promise.all([
    db.stockJournalLine.findMany({
      where: { workspaceId, journalId: { in: challanIds }, quantity: { gt: 0 } },
      include: { item: { select: { name: true, unit: true, hsnCode: true, gstRate: true } } }, orderBy: { lineNo: "asc" },
    }),
    db.stockJournalLine.findMany({
      where: { workspaceId, journal: { sourceId: { in: challanIds }, kind: "JOB_IN", status: "POSTED" }, role: { in: ["RETURN", "CONSUME"] }, quantity: { lt: 0 } },
      include: { journal: { select: { sourceId: true } } },
    }),
  ]);
  for (const l of sent) {
    const map = out.get(l.journalId) ?? new Map<string, ChallanItem>();
    const row = map.get(l.itemId) ?? { itemId: l.itemId, name: l.item.name, unit: l.item.unit, hsn: l.item.hsnCode, gstRate: l.item.gstRate.toString(), sent: dec(0), value: dec(0), back: dec(0), used: dec(0), waste: dec(0), left: dec(0) };
    row.sent = row.sent.plus(dec(l.quantity));
    row.value = row.value.plus(dec(l.value));
    row.left = row.left.plus(dec(l.quantity));
    map.set(l.itemId, row);
    out.set(l.journalId, map);
  }
  for (const l of received) {
    const row = out.get(l.journal.sourceId!)?.get(l.itemId);
    if (!row) continue;
    const qty = dec(l.quantity).neg();
    if (l.role === "RETURN") row.back = row.back.plus(qty);
    else {
      row.used = row.used.plus(qty);
      row.waste = row.waste.plus(dec(l.waste));
    }
    row.left = row.left.minus(qty);
  }
  return out;
}

// ───────────────────────────── Receiving back ─────────────────────────────

export const jobInInput = z.object({
  source: z.string().min(1),
  date: day,
  into: z.string().min(1),
  workerChallan: z.string().trim().max(16).regex(/^[A-Za-z0-9/-]*$/, "challan").optional(),
  workerChallanDate: blank(day),
  natureOfJob: z.string().trim().min(1).max(70),
  charges: blank(amount),
  narration: z.string().trim().max(400).optional(),
  /** Goods back as they were sent. */
  returned: z.array(z.object({ item: z.string().min(1), qty: quantity })).max(100).default([]),
  /** Processed goods received. */
  made: z.array(z.object({ item: z.string().min(1), qty: quantity })).max(100).default([]),
  /** Inputs from the challan used up in processing, and of that, what was lost or wasted. */
  used: z.array(z.object({ item: z.string().min(1), qty: quantity, waste: blank(z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/, "waste")) })).max(100).default([]),
  requestId: z.string().uuid(),
});

/** Records goods received back from a job worker against the challan they were sent on. */
export async function receiveFromJobWork(ctx: ServiceCtx, raw: z.input<typeof jobInInput>) {
  requireCreate(ctx);
  const v = jobInInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const date = isoDate(parseISODate(v.date));
  return prisma.$transaction(async (tx) => {
    const repeat = await tx.stockJournal.findUnique({ where: { requestId: v.requestId } });
    if (repeat) {
      if (repeat.workspaceId !== workspaceId) throw conflict("This form was already used. Reload the page.");
      return repeat;
    }
    await tx.$queryRaw`SELECT id FROM stock_journals WHERE id = ${v.source} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const challan = await tx.stockJournal.findFirst({ where: { id: v.source, workspaceId, kind: "JOB_OUT" }, include: { party: true } });
    if (!challan) throw notFound("Job work challan not found.");
    if (challan.status !== "POSTED") throw conflict(`Challan ${challan.number} was cancelled.`);
    if (date < isoDate(challan.date)) throw badRequest(`Goods can't come back before they were sent on ${formatDate(isoDate(challan.date))}.`);
    const closed = await closedThrough(tx, workspaceId);
    if (closed && date <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}. Choose a later date.`);
    if (!v.returned.length && !v.made.length && !v.used.length) throw badRequest("Enter the goods received back, or the inputs used up.");
    if (v.made.length && !v.used.length) throw badRequest("Say which inputs from the challan were used up to make the processed goods.");
    if (v.workerChallanDate && v.workerChallanDate > date) throw badRequest("The job worker's challan can't be dated after the goods arrived.");

    const into = await tx.godown.findFirst({ where: { id: v.into, workspaceId, isActive: true } });
    if (!into || into.jobWorkerId) throw badRequest("Choose your own godown for the goods received.");
    const worker = await tx.godown.findFirst({ where: { workspaceId, jobWorkerId: challan.partyId! } });
    if (!worker) throw conflict("The job worker's godown is missing.");

    const balances = (await challanBalances(tx, workspaceId, [challan.id])).get(challan.id) ?? new Map<string, ChallanItem>();
    const takes = new Map<string, Decimal>();
    for (const [n, l] of v.returned.entries()) {
      if (!balances.has(l.item)) throw badRequest(`Returned line ${n + 1}: that item wasn't sent on ${challan.number}.`);
      takes.set(l.item, dec(takes.get(l.item)).plus(dec(l.qty)));
    }
    for (const [n, l] of v.used.entries()) {
      if (!balances.has(l.item)) throw badRequest(`Used line ${n + 1}: that item wasn't sent on ${challan.number}.`);
      if (dec(l.waste || 0).gt(dec(l.qty))) throw badRequest(`Used line ${n + 1}: the waste can't be more than the quantity used.`);
      takes.set(l.item, dec(takes.get(l.item)).plus(dec(l.qty)));
    }
    for (const [itemId, qty] of takes) {
      const b = balances.get(itemId)!;
      if (qty.gt(b.left)) throw conflict(`Only ${b.left.toString()} ${b.unit} of ${b.name} ${b.left.eq(1) ? "is" : "are"} still with the job worker on ${challan.number}.`);
    }
    await jobItems(tx, workspaceId, v.made.map((l) => l.item), (n) => `Received line ${n + 1}`);

    const lines: { lineNo: number; itemId: string; godownId: string; quantity: string; role: string; waste?: string | null }[] = [];
    const push = (l: Omit<(typeof lines)[number], "lineNo">) => lines.push({ ...l, lineNo: lines.length + 1 });
    for (const l of v.returned) {
      push({ itemId: l.item, godownId: worker.id, quantity: dec(l.qty).neg().toFixed(3), role: "RETURN" });
      push({ itemId: l.item, godownId: into.id, quantity: dec(l.qty).toFixed(3), role: "RETURN" });
    }
    for (const l of v.used) push({ itemId: l.item, godownId: worker.id, quantity: dec(l.qty).neg().toFixed(3), role: "CONSUME", waste: dec(l.waste || 0).gt(0) ? dec(l.waste!).toFixed(3) : null });
    for (const l of v.made) push({ itemId: l.item, godownId: into.id, quantity: dec(l.qty).toFixed(3), role: "PRODUCE" });

    const taken = async (n: string) => Boolean(await tx.stockJournal.findFirst({ where: { workspaceId, number: n }, select: { id: true } }));
    const number = await nextDocumentNumber(tx, workspaceId, "JOB_WORK_IN", date, ctx.workspace.fyStartMonth, JOB_WORK.receiptPrefix, taken);
    const charges = v.charges && dec(v.charges).gt(0) ? money2(v.charges) : null;
    const journal = await tx.stockJournal.create({
      data: {
        workspaceId, number, date: parseISODate(date), kind: "JOB_IN", partyId: challan.partyId, sourceId: challan.id, goodsType: challan.goodsType,
        workerChallan: v.workerChallan || null, workerChallanDate: v.workerChallanDate ? parseISODate(v.workerChallanDate) : null, natureOfJob: v.natureOfJob,
        additionalCost: v.made.length ? charges : null, costs: v.made.length && charges ? [{ description: "Job charges", amount: charges }] : undefined,
        narration: v.narration || null, requestId: v.requestId, createdById: ctx.actor.id!, createdByName: ctx.actor.name,
        lines: { create: lines.map((l) => ({ ...l, workspaceId })) },
      },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_JOURNAL", entityId: journal.id, action: "JOB_WORK_RECEIVED", after: { number, date, challan: challan.number, returned: v.returned, made: v.made, used: v.used, charges }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return journal;
  }, { maxWait: 10_000, timeout: 30_000 });
}

// ───────────────────────────── Lists ─────────────────────────────

export type ChallanRow = {
  id: string; number: string; date: string; party: string; partyId: string; goodsType: GoodsType; status: string; due: string;
  items: ChallanItem[]; value: Decimal; open: boolean; overdue: boolean;
};

/** Challans sent, newest first, with what's still out and when it falls due. */
export async function listChallans(workspaceId: string, today: string, opts: { show?: "open" | "all"; partyId?: string } = {}): Promise<ChallanRow[]> {
  const challans = await prisma.stockJournal.findMany({
    where: { workspaceId, kind: "JOB_OUT", ...(opts.partyId ? { partyId: opts.partyId } : {}), ...(opts.show === "open" ? { status: "POSTED" } : {}) },
    include: { party: { select: { name: true } } }, orderBy: [{ date: "desc" }, { number: "desc" }], take: 500,
  });
  const balances = await challanBalances(prisma, workspaceId, challans.map((c) => c.id));
  const rows = challans.map((c) => {
    const items = [...(balances.get(c.id)?.values() ?? [])];
    const goodsType = (c.goodsType === "CAPITAL" ? "CAPITAL" : "INPUTS") as GoodsType;
    const due = dueBack(isoDate(c.date), goodsType);
    const open = c.status === "POSTED" && items.some((i) => i.left.gt(0));
    return {
      id: c.id, number: c.number, date: isoDate(c.date), party: c.party?.name ?? "", partyId: c.partyId ?? "", goodsType, status: c.status, due,
      items, value: items.reduce((s, i) => s.plus(i.value), dec(0)), open, overdue: open && due < today,
    };
  });
  return opts.show === "open" ? rows.filter((r) => r.open) : rows;
}

// ───────────────────────────── Cancelling ─────────────────────────────

/** A challan with goods already received back against it can't be cancelled until those receipts are. */
export async function assertChallanCancellable(tx: Tx, journal: { id: string; kind: string; number: string }) {
  if (journal.kind !== "JOB_OUT") return;
  const back = await tx.stockJournal.findFirst({ where: { sourceId: journal.id, status: "POSTED" }, select: { number: true } });
  if (back) throw conflict(`Goods have come back against ${journal.number} on ${back.number}. Cancel that first.`);
}

// ───────────────────────────── ITC-04 ─────────────────────────────

/** A specified period of Form GST ITC-04 (rule 45(3)): a half-year if last year's turnover was over ₹5 crore, else the year. */
export type Itc04Period = { key: string; label: string; from: string; to: string; due: string };

export function itc04Period(key: string): Itc04Period | null {
  const m = /^(\d{4})(?:-(H1|H2))?$/.exec(key);
  if (!m) return null;
  const y = Number(m[1]);
  const fy = `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
  if (m[2] === "H1") return { key, label: `April–September ${y} (${fy})`, from: `${y}-04-01`, to: `${y}-09-30`, due: `${y}-10-25` };
  if (m[2] === "H2") return { key, label: `October ${y}–March ${y + 1} (${fy})`, from: `${y}-10-01`, to: `${y + 1}-03-31`, due: `${y + 1}-04-25` };
  return { key, label: `Financial year ${fy}`, from: `${y}-04-01`, to: `${y + 1}-03-31`, due: `${y + 1}-04-25` };
}

const ddmmyyyy = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const stateCell = (code: string | null) => (code && states[code] ? `${code}-${states[code]}` : "");
const num = (d: Decimal, places = 3) => d.toDecimalPlaces(places).toString();

export type Itc04Sent = {
  journalId: string; gstin: string; state: string; challan: string; date: string; goodsType: GoodsType; description: string; uqc: string;
  qty: Decimal; value: Decimal; igst: string; cgst: string; sgst: string; cess: string;
};
export type Itc04Back = {
  journalId: string; gstin: string; state: string; challan: string; challanDate: string; workerChallan: string; workerChallanDate: string;
  nature: string; description: string; uqc: string; qty: Decimal; wasteUqc: string; wasteQty: Decimal | null;
};

/** Table 4 (sent) and table 5A (received back from the same job worker) for one GSTIN and period. */
export async function itc04(workspaceId: string, registrationId: string, period: Itc04Period) {
  const reg = await prisma.gstRegistration.findFirst({ where: { id: registrationId, workspaceId } });
  if (!reg) throw notFound("GST registration not found.");
  const regs = await prisma.gstRegistration.count({ where: { workspaceId } });
  // Challans saved without a registration count under the only one there is.
  const mine = regs === 1 ? { OR: [{ gstRegistrationId: reg.id }, { gstRegistrationId: null }] } : { gstRegistrationId: reg.id };
  const range = { gte: parseISODate(period.from), lte: parseISODate(period.to) };
  const ourState = reg.gstin.slice(0, 2);
  const [sentJournals, backJournals] = await Promise.all([
    prisma.stockJournal.findMany({
      where: { workspaceId, kind: "JOB_OUT", status: "POSTED", date: range, ...mine },
      include: { party: true, lines: { where: { quantity: { gt: 0 } }, include: { item: true }, orderBy: { lineNo: "asc" } } }, orderBy: [{ date: "asc" }, { number: "asc" }],
    }),
    prisma.stockJournal.findMany({
      where: { workspaceId, kind: "JOB_IN", status: "POSTED", date: range, source: mine },
      include: { party: true, source: true, lines: { include: { item: true }, orderBy: { lineNo: "asc" } } }, orderBy: [{ date: "asc" }, { number: "asc" }],
    }),
  ]);
  const party = (p: { gstin: string | null; state: string | null } | null) => ({ gstin: p?.gstin ?? "", state: p?.gstin ? "" : stateCell(p?.state ?? null) });
  const sent: Itc04Sent[] = sentJournals.flatMap((j) => j.lines.map((l) => {
    const rate = dec(l.item.gstRate);
    const theirs = j.party?.gstin?.slice(0, 2) ?? j.party?.state ?? ourState;
    const local = theirs === ourState;
    return {
      journalId: j.id, ...party(j.party), challan: j.number, date: isoDate(j.date), goodsType: (j.goodsType === "CAPITAL" ? "CAPITAL" : "INPUTS") as GoodsType,
      description: cut(l.item.name, 50), uqc: l.item.unit, qty: dec(l.quantity), value: dec(l.value),
      igst: local ? "0" : num(rate, 2), cgst: local ? num(rate.div(2), 2) : "0", sgst: local ? num(rate.div(2), 2) : "0", cess: "0",
    };
  }));
  const back: Itc04Back[] = backJournals.flatMap((j) => {
    const received = j.lines.filter((l) => l.role !== "CONSUME" && dec(l.quantity).gt(0));
    // Losses and wastes, per unit, go on the receipt's rows in turn.
    const waste = new Map<string, Decimal>();
    for (const l of j.lines) if (l.role === "CONSUME" && l.waste && dec(l.waste).gt(0)) waste.set(l.item.unit, dec(waste.get(l.item.unit)).plus(dec(l.waste)));
    const wastes = [...waste.entries()];
    const rows = received.map((l, n) => ({
      journalId: j.id, ...party(j.party), challan: j.source?.number ?? "", challanDate: j.source ? isoDate(j.source.date) : "",
      workerChallan: j.workerChallan ?? "", workerChallanDate: j.workerChallanDate ? isoDate(j.workerChallanDate) : "",
      nature: cut(j.natureOfJob ?? "", 70), description: cut(l.item.name, 70), uqc: l.item.unit, qty: dec(l.quantity),
      wasteUqc: wastes[n]?.[0] ?? "", wasteQty: wastes[n]?.[1] ?? null,
    }));
    // Everything used up as waste, nothing received: one row for the loss.
    if (!rows.length && wastes.length) {
      const first = j.lines.find((l) => l.role === "CONSUME")!;
      rows.push({
        journalId: j.id, ...party(j.party), challan: j.source?.number ?? "", challanDate: j.source ? isoDate(j.source.date) : "",
        workerChallan: j.workerChallan ?? "", workerChallanDate: j.workerChallanDate ? isoDate(j.workerChallanDate) : "",
        nature: cut(j.natureOfJob ?? "", 70), description: cut(first.item.name, 70), uqc: first.item.unit, qty: dec(0), wasteUqc: wastes[0][0], wasteQty: wastes[0][1],
      });
    }
    return rows;
  });
  return { registration: reg, sent, back };
}

/** Rows to paste into the GST offline tool's “Table 4” sheet, in its column order. */
export function itc04SentCsv(rows: Itc04Sent[]) {
  return [
    ["GSTIN of Job Worker (JW)", "State (in case of unregistered JW)", "Job Worker's Type", "Challan Number", "Challan Date (dd-mm-yyyy)", "Types of Goods", "Description of Goods", "Unique Quantity Code (UQC)", "Quantity", "Taxable Value (In Rupees)", "Integrated Tax Rate (%)", "Central Tax Rate (%)", "State/UT Tax Rate (%)", "Cess Amount"],
    ...rows.map((r) => [r.gstin, r.state, "Non SEZ", r.challan, ddmmyyyy(r.date), GOODS_LABEL[r.goodsType], r.description, r.uqc, num(r.qty, 2), money2(r.value), r.igst, r.cgst, r.sgst, r.cess]),
  ];
}

/** Rows to paste into the offline tool's “Table 5A” sheet, in its column order. */
export function itc04BackCsv(rows: Itc04Back[]) {
  return [
    ["GSTIN of Job Worker (JW)", "State (in case of unregistered JW)", "Original Challan Number issued by Principal", "Original Challan Date issued by Principal (dd-mm-yyyy)", "Challan Number issued by Job worker", "Challan Date issued by Job worker (dd-mm-yyyy)", "Nature of Job Work done", "Description of Goods", "Unique Quantity Code (UQC)", "Quantity", "UQC (Losses and wastes)", "Quantity (Losses and wastes)"],
    ...rows.map((r) => [r.gstin, r.state, r.challan, r.challanDate ? ddmmyyyy(r.challanDate) : "", r.workerChallan, r.workerChallanDate ? ddmmyyyy(r.workerChallanDate) : "", r.nature, r.description, r.uqc, num(r.qty, 2), r.wasteUqc, r.wasteQty ? num(r.wasteQty, 2) : ""]),
  ];
}
