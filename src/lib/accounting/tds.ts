import { csvSafeCell } from "@/lib/export/formats";
import type { Tx } from "@/lib/db";
import { prisma } from "@/lib/db";
import type { TransactionStatus } from "@prisma/client";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { addDays, isoDate, parseISODate } from "@/lib/dates";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { isMoneyAccount } from "./account-roles";
import { ensureLedger } from "./system-ledgers";
import {
  DEFAULT_SECTIONS, depositDueDate, NOTE_CODE, partyPan, quarterRange, rateFor, taxYearOf, workOut,
  type EntryKind, type TdsKind,
} from "./tds-rules";

type Db = Tx | typeof prisma;
const DEAD: TransactionStatus[] = ["REVERSED", "REJECTED"];
const live = (status: string) => !(DEAD as string[]).includes(status);

/** Every workspace starts with the usual sections; they can be changed or added to later. */
export async function ensureSections(db: Db, workspaceId: string) {
  if (await db.tdsSection.count({ where: { workspaceId } })) return;
  await db.tdsSection.createMany({ data: DEFAULT_SECTIONS.map((s) => ({ workspaceId, ...s })), skipDuplicates: true });
}

export async function listSections(workspaceId: string) {
  await ensureSections(prisma, workspaceId);
  return prisma.tdsSection.findMany({ where: { workspaceId }, orderBy: [{ kind: "desc" }, { oldSection: "asc" }, { name: "asc" }] });
}

export type SectionView = {
  id: string; kind: TdsKind; name: string; section: string; oldSection: string | null; paymentCode: string | null;
  rateIndividual: string; rateOther: string; rateNoPan: string; thresholdSingle: string | null; thresholdYear: string | null; onExcess: boolean; isActive: boolean;
};
export function sectionView(s: Awaited<ReturnType<typeof listSections>>[number]): SectionView {
  return {
    id: s.id, kind: s.kind as TdsKind, name: s.name, section: s.section, oldSection: s.oldSection, paymentCode: s.paymentCode,
    rateIndividual: s.rateIndividual.toString(), rateOther: s.rateOther.toString(), rateNoPan: s.rateNoPan.toString(),
    thresholdSingle: s.thresholdSingle?.toString() ?? null, thresholdYear: s.thresholdYear?.toString() ?? null, onExcess: s.onExcess, isActive: s.isActive,
  };
}

/** "194C · Contractors and sub-contractors" */
export const sectionLabel = (s: { name: string; oldSection: string | null; section: string }) => `${s.oldSection ?? s.section} · ${s.name}`;

const LEDGERS = {
  "TDS-PAYABLE": { name: "TDS Payable", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "TDS deducted from suppliers, to be deposited with the government." },
  "TCS-PAYABLE": { name: "TCS Payable", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "TCS collected from customers, to be deposited with the government." },
  "TDS-RECEIVABLE": { name: "TDS Receivable", type: "ASSET", subtype: "CURRENT_ASSET", groups: ["Loans & Advances (Asset)", "Current Assets"], description: "TDS your customers deducted from what they paid you. Claim it in your income tax return." },
  "TDS-INTEREST": { name: "Interest and fees on TDS/TCS", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Interest for late deposit and late fees on TDS and TCS returns." },
} as const;
export type TdsLedgerCode = keyof typeof LEDGERS;

/** Finds the ledger for TDS or TCS, or makes it the first time it is needed. */
export async function tdsLedger(tx: Tx, ctx: ServiceCtx, code: TdsLedgerCode) {
  return ensureLedger(tx, ctx, code, LEDGERS[code]);
}

export type TdsPlan = {
  kind: EntryKind; sectionId: string | null; label: string; pan: string | null;
  base: Decimal; taxable: Decimal; rate: Decimal; amount: Decimal; note: string | null;
};

/** What this party's documents under one section already add up to in the tax year. */
async function yearSoFar(db: Db, workspaceId: string, kind: EntryKind, partyId: string, sectionId: string, isoDay: string) {
  const year = taxYearOf(isoDay);
  const sum = await db.tdsEntry.aggregate({
    where: { workspaceId, kind, partyId, sectionId, date: { gte: new Date(Date.UTC(year, 3, 1)), lt: new Date(Date.UTC(year + 1, 3, 1)) }, transaction: { status: { notIn: DEAD } } },
    _sum: { base: true, taxable: true },
  });
  return { base: dec(sum._sum.base), taxable: dec(sum._sum.taxable) };
}

/**
 * Works out TDS on a supplier bill or TCS on a sales invoice. The party's row must already be locked,
 * so two documents for the same party can't both miss the yearly limit.
 */
export async function planTds(
  tx: Tx,
  workspaceId: string,
  input: { kind: TdsKind; sectionId: string; party: { id: string; pan: string | null; gstin: string | null }; base: Decimal; date: string; rate?: string },
): Promise<TdsPlan> {
  const section = await tx.tdsSection.findFirst({ where: { id: input.sectionId, workspaceId, kind: input.kind, isActive: true } });
  if (!section) throw badRequest(input.kind === "TCS" ? "Choose one of your TCS sections." : "Choose one of your TDS sections.");
  const pan = partyPan(input.party.pan, input.party.gstin);
  const standard = rateFor({ rateIndividual: section.rateIndividual.toString(), rateOther: section.rateOther.toString(), rateNoPan: section.rateNoPan.toString() }, pan);
  const rate = input.rate ? dec(input.rate) : dec(standard);
  if (rate.gt(standard)) throw badRequest(`The ${input.kind} rate can't be more than ${dec(standard).toString()}% for this party.`);
  const prior = await yearSoFar(tx, workspaceId, input.kind, input.party.id, section.id, input.date);
  const work = workOut(
    { thresholdSingle: section.thresholdSingle?.toString() ?? null, thresholdYear: section.thresholdYear?.toString() ?? null, onExcess: section.onExcess },
    { base: input.base, rate, standardRate: standard, hasPan: Boolean(pan), priorBase: prior.base, priorTaxable: prior.taxable },
  );
  return { kind: input.kind, sectionId: section.id, label: section.oldSection ?? section.section, pan, base: input.base, taxable: work.taxable, rate, amount: work.amount, note: work.note };
}

/** TDS a customer deducted from a payment to us: only the amount is known. */
export async function customerTdsPlan(tx: Tx, workspaceId: string, input: { sectionId?: string; party: { pan: string | null; gstin: string | null }; received: Decimal; amount: Decimal }): Promise<TdsPlan> {
  const section = input.sectionId ? await tx.tdsSection.findFirst({ where: { id: input.sectionId, workspaceId, kind: "TDS" } }) : null;
  if (input.sectionId && !section) throw badRequest("Choose one of your TDS sections.");
  const base = input.received.plus(input.amount);
  return {
    kind: "TDS_BY_CUSTOMER", sectionId: section?.id ?? null, label: section ? (section.oldSection ?? section.section) : "", pan: partyPan(input.party.pan, input.party.gstin),
    base, taxable: base, rate: input.amount.div(base).times(100).toDecimalPlaces(3), amount: input.amount, note: null,
  };
}

export async function saveTdsEntry(tx: Tx, input: { workspaceId: string; transactionId: string; party: { id: string; name: string }; date: Date; plan: TdsPlan }) {
  const { plan } = input;
  return tx.tdsEntry.create({
    data: {
      workspaceId: input.workspaceId, kind: plan.kind, transactionId: input.transactionId, sectionId: plan.sectionId, partyId: input.party.id, partyName: input.party.name.slice(0, 160),
      pan: plan.pan, date: input.date, base: money2(plan.base), taxable: money2(plan.taxable), rate: plan.rate.toFixed(3), amount: money2(plan.amount), note: plan.note,
    },
  });
}

/** For the billing form: each party's last section, and what each party and section add up to this tax year. */
export async function tdsFormData(workspaceId: string, today: string) {
  const year = taxYearOf(today);
  const [last, sums] = await Promise.all([
    prisma.$queryRaw<{ partyId: string; sectionId: string }[]>`SELECT DISTINCT ON ("partyId") "partyId","sectionId" FROM tds_entries
      WHERE "workspaceId"=${workspaceId} AND "sectionId" IS NOT NULL AND kind IN ('TDS','TCS') ORDER BY "partyId","createdAt" DESC`,
    prisma.tdsEntry.groupBy({
      by: ["partyId", "sectionId"],
      where: { workspaceId, kind: { in: ["TDS", "TCS"] }, date: { gte: new Date(Date.UTC(year, 3, 1)), lt: new Date(Date.UTC(year + 1, 3, 1)) }, transaction: { status: { notIn: DEAD } } },
      _sum: { base: true, taxable: true },
    }),
  ]);
  return {
    lastSection: Object.fromEntries(last.map((r) => [r.partyId, r.sectionId])),
    yearSoFar: Object.fromEntries(sums.map((s) => [`${s.partyId}:${s.sectionId}`, { base: money2(s._sum.base), taxable: money2(s._sum.taxable) }])),
  };
}

const optionalMoney = z.union([z.literal(""), z.string().regex(/^\d{1,12}(\.\d{1,2})?$/)]).optional();
export const challanInput = z.object({
  kind: z.enum(["TDS", "TCS"]),
  section: z.string().min(1),
  entries: z.array(z.string().min(1)).min(1).max(1000),
  date: z.string(),
  account: z.string().min(1),
  bsr: z.string().trim().regex(/^\d{7}$/),
  serial: z.string().trim().regex(/^\d{5}$/),
  interest: optionalMoney,
  fee: optionalMoney,
  requestId: z.string().uuid(),
});

/** Records a TDS or TCS deposit: pays the tax (and any interest or fee) from the bank and marks the entries deposited. */
export async function recordChallan(ctx: ServiceCtx, raw: z.input<typeof challanInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Recording a deposit needs permission to create transactions.");
  const v = challanInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const date = parseISODate(v.date);
  const ids = [...new Set(v.entries)];
  return prisma.$transaction(async (tx) => {
    const existing = await tx.tdsChallan.findUnique({ where: { requestId: v.requestId }, include: { transaction: true } });
    if (existing) {
      if (existing.workspaceId !== workspaceId) throw conflict("Reload the page and try again.");
      return existing.transaction;
    }
    const bank = await tx.account.findFirst({ where: { id: v.account, workspaceId, isActive: true } });
    if (!bank || !isMoneyAccount(bank)) throw badRequest("Choose the bank or cash account the deposit was paid from.");
    const section = await tx.tdsSection.findFirst({ where: { id: v.section, workspaceId, kind: v.kind } });
    if (!section) throw badRequest(`Choose one of your ${v.kind} sections.`);
    await tx.$queryRaw`SELECT id FROM tds_entries WHERE id = ANY(${ids}) AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const entries = await tx.tdsEntry.findMany({
      where: { id: { in: ids }, workspaceId, kind: v.kind, sectionId: section.id },
      include: { transaction: { select: { status: true, invoiceNumber: true } }, challan: { include: { transaction: { select: { status: true } } } } },
    });
    if (entries.length !== ids.length) throw badRequest(`Some of the chosen entries aren't ${v.kind} under ${sectionLabel(section)}. Reload the page and choose again.`);
    for (const e of entries) {
      const what = `${e.partyName}'s ${e.transaction.invoiceNumber ?? "entry"}`;
      if (e.transaction.status !== "POSTED") throw conflict(`${what} isn't posted yet, so its ${v.kind} can't be deposited.`);
      if (e.challan && live(e.challan.transaction.status)) throw conflict(`${what} was already deposited with challan ${e.challan.serialNo} of ${isoDate(e.challan.date)}.`);
      if (!dec(e.amount).gt(0)) throw badRequest(`Nothing was ${v.kind === "TDS" ? "deducted" : "collected"} on ${what}.`);
      if (e.date > date) throw badRequest(`The deposit date is before ${what} on ${isoDate(e.date)}.`);
    }
    const tax = entries.reduce((s, e) => s.plus(e.amount), dec(0));
    const interest = dec(v.interest || "0");
    const fee = dec(v.fee || "0");
    const total = tax.plus(interest).plus(fee);
    const payable = await tdsLedger(tx, ctx, v.kind === "TDS" ? "TDS-PAYABLE" : "TCS-PAYABLE");
    const line = (accountId: string, debit: boolean, value: Decimal, description: string) => ({ accountId, debit: debit ? money2(value) : "0", credit: debit ? "0" : money2(value), description });
    const lines = [line(payable.id, true, tax, `${v.kind} ${sectionLabel(section)}`)];
    if (interest.plus(fee).gt(0)) {
      const charges = await tdsLedger(tx, ctx, "TDS-INTEREST");
      if (interest.gt(0)) lines.push(line(charges.id, true, interest, "Interest for late deposit"));
      if (fee.gt(0)) lines.push(line(charges.id, true, fee, "Late fee"));
    }
    lines.push(line(bank.id, false, total, `Challan ${v.bsr}/${v.serial}`));
    const reference = `${v.bsr}/${v.serial}`;
    const txn = await createTransaction(ctx, { type: "JOURNAL", date: v.date, description: `${v.kind} deposit · ${sectionLabel(section)} · challan ${v.serial}`, reference, lines }, {
      db: tx, source: "MANUAL", intent: ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, money2(total)) ? "post" : "submit",
      extra: { externalRef: v.requestId, voucherType: "PAYMENT" },
    });
    const challan = await tx.tdsChallan.create({
      data: { workspaceId, kind: v.kind, transactionId: txn.id, date, bsrCode: v.bsr, serialNo: v.serial, tax: money2(tax), interest: money2(interest), fee: money2(fee), requestId: v.requestId, createdById: ctx.actor.id, createdByName: ctx.actor.name },
    });
    await tx.tdsEntry.updateMany({ where: { id: { in: ids } }, data: { challanId: challan.id } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TDS_CHALLAN", entityId: challan.id, transactionId: txn.id, action: "CREATED", after: { ...challan, entries: ids.length }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return txn;
  }, { timeout: 30000 });
}

export type EntryState = "deposited" | "due" | "overdue" | "below" | "waiting" | "claim";
export type EntryRow = {
  id: string; date: string; partyId: string; partyName: string; pan: string | null; sectionId: string | null; section: string; sectionName: string;
  base: string; taxable: string; rate: string; amount: string; note: string | null; dueDate: string | null; state: EntryState;
  transactionId: string; reference: string | null; challan: { id: string; date: string; bsr: string; serial: string; transactionId: string } | null;
};

function rowOf(e: Awaited<ReturnType<typeof loadEntries>>[number], today: string): EntryRow {
  const challan = e.challan && live(e.challan.transaction.status) ? e.challan : null;
  const date = isoDate(e.date);
  const dueDate = e.kind === "TDS_BY_CUSTOMER" ? null : depositDueDate(e.kind as TdsKind, date);
  const state: EntryState = e.kind === "TDS_BY_CUSTOMER" ? "claim"
    : !dec(e.amount).gt(0) ? "below"
    : challan ? "deposited"
    : e.transaction.status !== "POSTED" ? "waiting"
    : dueDate! < today ? "overdue" : "due";
  return {
    id: e.id, date, partyId: e.partyId, partyName: e.partyName, pan: e.pan, sectionId: e.sectionId, section: e.section ? (e.section.oldSection ?? e.section.section) : "", sectionName: e.section?.name ?? "",
    base: money2(e.base), taxable: money2(e.taxable), rate: dec(e.rate).toString(), amount: money2(e.amount), note: e.note, dueDate, state,
    transactionId: e.transactionId, reference: e.transaction.invoiceNumber,
    challan: challan ? { id: challan.id, date: isoDate(challan.date), bsr: challan.bsrCode, serial: challan.serialNo, transactionId: challan.transactionId } : null,
  };
}

function loadEntries(workspaceId: string, where: { kind: EntryKind; from?: string; to?: string; sectionId?: string; undeposited?: boolean }) {
  return prisma.tdsEntry.findMany({
    where: {
      workspaceId, kind: where.kind, transaction: { status: { notIn: DEAD } },
      ...(where.from || where.to ? { date: { ...(where.from ? { gte: parseISODate(where.from) } : {}), ...(where.to ? { lte: parseISODate(where.to) } : {}) } } : {}),
      ...(where.sectionId ? { sectionId: where.sectionId } : {}),
      ...(where.undeposited ? { amount: { gt: 0 }, OR: [{ challanId: null }, { challan: { transaction: { status: { in: DEAD } } } }] } : {}),
    },
    include: { section: true, transaction: { select: { status: true, invoiceNumber: true } }, challan: { include: { transaction: { select: { status: true } } } } },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
}

/** One quarter of TDS deducted, TCS collected or TDS deducted by customers, with deposits and what is still owed. */
export async function tdsOverview(workspaceId: string, kind: EntryKind, quarter: string, today: string) {
  const range = quarterRange(quarter);
  const [entries, open] = await Promise.all([
    loadEntries(workspaceId, { kind, from: range.from, to: range.to }),
    kind === "TDS_BY_CUSTOMER" ? Promise.resolve([]) : loadEntries(workspaceId, { kind, undeposited: true }),
  ]);
  const rows = entries.map((e) => rowOf(e, today));
  const challanIds = [...new Set(rows.map((r) => r.challan?.id).filter((id): id is string => Boolean(id)))];
  const challans = challanIds.length
    ? await prisma.tdsChallan.findMany({ where: { id: { in: challanIds } }, include: { entries: { select: { amount: true, sectionId: true, section: { select: { name: true, oldSection: true, section: true } } } } }, orderBy: { date: "asc" } })
    : [];
  const sum = (list: EntryRow[]) => list.reduce((s, r) => s.plus(r.amount), dec(0));
  const openRows = open.map((e) => rowOf(e, today));
  return {
    range,
    rows,
    totals: {
      amount: money2(sum(rows)),
      deposited: money2(sum(rows.filter((r) => r.state === "deposited"))),
      open: money2(sum(openRows.filter((r) => r.state !== "waiting"))),
      overdue: money2(sum(openRows.filter((r) => r.state === "overdue"))),
      overdueCount: openRows.filter((r) => r.state === "overdue").length,
      missingPan: rows.filter((r) => !r.pan && dec(r.amount).gt(0)).length,
    },
    challans: challans.map((c) => ({
      id: c.id, date: isoDate(c.date), bsr: c.bsrCode, serial: c.serialNo, tax: money2(c.tax), interest: money2(c.interest), fee: money2(c.fee), transactionId: c.transactionId,
      section: c.entries[0]?.section ? sectionLabel(c.entries[0].section) : "",
    })),
  };
}

/** The entries a deposit can cover: posted, deducted, and not yet deposited. */
export async function depositableEntries(workspaceId: string, kind: TdsKind, today: string) {
  const rows = (await loadEntries(workspaceId, { kind, undeposited: true })).map((e) => rowOf(e, today));
  return rows.filter((r) => r.state === "due" || r.state === "overdue");
}

const csvCell = (v: string | number | null | undefined) => {
  const s = csvSafeCell(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (header: string[], rows: (string | number | null)[][]) => [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * The rows of the quarterly return, ready to copy into the return preparation utility:
 * one per deduction or collection, with its challan. Customers' deductions come out as a list to match with Form 26AS / AIS.
 */
export async function returnCsv(workspaceId: string, kind: EntryKind, quarter: string, today: string) {
  const { rows } = await tdsOverview(workspaceId, kind, quarter, today);
  const sections = await prisma.tdsSection.findMany({ where: { workspaceId }, select: { id: true, section: true, paymentCode: true } });
  const byId = new Map(sections.map((s) => [s.id, s]));
  if (kind === "TDS_BY_CUSTOMER") {
    return csv(
      ["Customer", "Customer PAN", "Section", "Date received", "Amount settled", "TDS deducted", "Invoice"],
      rows.map((r) => [r.partyName, r.pan, r.section, dmy(r.date), r.base, r.amount, r.reference]),
    );
  }
  const taxed = rows.filter((r) => dec(r.amount).gt(0));
  const paid = kind === "TDS" ? "Amount paid or credited" : "Amount received or debited";
  return csv(
    ["Sr no", "Section", "Old section", "Payment code", kind === "TDS" ? "Deductee PAN" : "Collectee PAN", kind === "TDS" ? "Deductee name" : "Collectee name",
      kind === "TDS" ? "Date of payment or credit" : "Date of receipt or debit", paid, "Rate %", kind === "TDS" ? "TDS" : "TCS", kind === "TDS" ? "Date of deduction" : "Date of collection",
      "Reason code", "Challan BSR code", "Challan date", "Challan serial no", "Bill or invoice no"],
    taxed.map((r, n) => [
      n + 1, byId.get(r.sectionId ?? "")?.section ?? "", r.section, byId.get(r.sectionId ?? "")?.paymentCode ?? "", r.pan ?? "PANNOTAVBL", r.partyName,
      dmy(r.date), r.taxable, r.rate, r.amount, dmy(r.date), r.note ? (NOTE_CODE[r.note] ?? "") : "",
      r.challan?.bsr ?? "", r.challan ? dmy(r.challan.date) : "", r.challan?.serial ?? "", r.reference,
    ]),
  );
}

const rateField = z.string().trim().regex(/^\d{1,2}(\.\d{1,3})?$/);
const limitField = z.union([z.literal(""), z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/)]);
export const sectionInput = z.object({
  id: z.string().optional(),
  kind: z.enum(["TDS", "TCS"]),
  name: z.string().trim().min(2).max(120),
  section: z.string().trim().min(1).max(40),
  oldSection: z.string().trim().max(12),
  paymentCode: z.union([z.literal(""), z.string().trim().regex(/^[0-9A-Z]{1,8}$/)]),
  rateIndividual: rateField, rateOther: rateField, rateNoPan: rateField,
  thresholdSingle: limitField, thresholdYear: limitField,
  onExcess: z.boolean(), isActive: z.boolean(),
});

/** Adds a section or changes one. Changing a rate only affects documents entered afterwards. */
export async function saveSection(ctx: ServiceCtx, raw: z.input<typeof sectionInput>) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Changing TDS and TCS sections needs permission to manage accounts.");
  const v = sectionInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  if (v.onExcess && !v.thresholdYear) throw badRequest("Enter the yearly limit to tax only the amount above it.");
  const data = {
    kind: v.kind, name: v.name, section: v.section, oldSection: v.oldSection || null, paymentCode: v.paymentCode || null,
    rateIndividual: v.rateIndividual, rateOther: v.rateOther, rateNoPan: v.rateNoPan,
    thresholdSingle: v.thresholdSingle || null, thresholdYear: v.thresholdYear || null, onExcess: v.onExcess, isActive: v.isActive,
  };
  return prisma.$transaction(async (tx) => {
    const clash = await tx.tdsSection.findFirst({ where: { workspaceId, kind: v.kind, name: v.name, ...(v.id ? { NOT: { id: v.id } } : {}) } });
    if (clash) throw conflict(`There is already a ${v.kind} section called ${v.name}.`);
    if (v.id) {
      const before = await tx.tdsSection.findFirst({ where: { id: v.id, workspaceId } });
      if (!before) throw badRequest("That section isn't in this workspace.");
      if (before.kind !== v.kind && (await tx.tdsEntry.count({ where: { sectionId: v.id } }))) throw conflict("This section is already used, so it can't switch between TDS and TCS.");
      const after = await tx.tdsSection.update({ where: { id: v.id }, data });
      await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TDS_SECTION", entityId: after.id, action: "UPDATED", before, after, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
      return after;
    }
    const created = await tx.tdsSection.create({ data: { workspaceId, ...data } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TDS_SECTION", entityId: created.id, action: "CREATED", after: created, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return created;
  });
}

/** Form 131 (was 16A) must be downloaded from TRACES within 15 days of the quarterly return's due date. */
export const certificateDue = (quarter: string) => addDays(quarterRange(quarter).returnDue.TDS, 15);

/** One supplier's TDS for a quarter, with the challans: a statement to send while the Form 131 from TRACES is awaited. */
export async function partyTdsStatement(workspaceId: string, partyId: string, quarter: string, today: string, companyName: string) {
  const range = quarterRange(quarter);
  const [party, profile, entries] = await Promise.all([
    prisma.account.findFirst({ where: { id: partyId, workspaceId }, select: { id: true, name: true, pan: true, gstin: true, address: true } }),
    prisma.invoiceProfile.findUnique({ where: { workspaceId } }),
    loadEntries(workspaceId, { kind: "TDS", from: range.from, to: range.to }),
  ]);
  if (!party) return null;
  const rows = entries.filter((e) => e.partyId === partyId && dec(e.amount).gt(0)).map((e) => rowOf(e, today));
  const sum = (f: (r: EntryRow) => string) => money2(rows.reduce((s, r) => s.plus(f(r)), dec(0)));
  return {
    quarter, range, certificateDue: certificateDue(quarter),
    deductor: { name: companyName, address: profile?.address ?? null, pan: profile?.pan ?? null, tan: profile?.tan ?? null },
    deductee: { name: party.name, pan: party.pan ?? partyPan(null, party.gstin), address: party.address },
    rows,
    totals: { paid: sum((r) => r.taxable), tds: sum((r) => r.amount), deposited: sum((r) => (r.state === "deposited" ? r.amount : "0")) },
  };
}
