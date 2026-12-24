/**
 * Recurring invoices: rent, retainers, maintenance. One is set up from a posted sales invoice and keeps its
 * items, ledgers and GST; each date it falls due makes a new invoice dated that day, numbered in the usual
 * series. They are made by the daily run, or when someone presses the button. The date moves on only when its
 * invoice is saved (both in one step), so nothing is made twice or missed; what goes wrong is kept to be shown.
 */
import { Prisma, type RecurringInvoice } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { ApiError, badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { addDays, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, money2 } from "@/lib/money";
import { loadWorkspaceContext, type WorkspaceContext } from "@/lib/auth/workspace";
import { reportProblem } from "@/lib/problems/report";
import { billAlterValues, type BillAlterValues } from "./alter";
import { billingInput, billingItem, saveBillIn } from "./billing";
import { emailDocument } from "./document-email";
import { invoiceTotals } from "./invoice-math";
import { datesDue, fillPlaceholders, FREQUENCIES, nextRecurringDate, type Frequency } from "./recurring-dates";
import type { ServiceCtx } from "./transactions";

/** What each invoice is made from: the billing form's fields, without the date, the number and the due date. */
const templateSchema = billingInput
  .pick({ party: true, account: true, taxAccount: true, gst: true, rate: true, registration: true, place: true, partyGstin: true, partyAddress: true, shipToName: true, shipToGstin: true, shipToAddress: true, shipToState: true, tdsSection: true, tdsRate: true, supplyType: true, lut: true, exportCountry: true, overLimit: true })
  .extend({ items: z.array(billingItem.omit({ sourceLine: true, batch: true, expiry: true, mfg: true, serials: true })).min(1).max(100), dueDays: z.number().int().min(0).max(365) });
export type RecurringTemplate = z.infer<typeof templateSchema>;
export const readTemplate = (json: unknown) => templateSchema.parse(json);

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const settings = {
  name: z.string().trim().min(1).max(120),
  occurrences: z.number().int().min(1).max(600).nullable(),
  endDate: day.nullable(),
  autoCreate: z.boolean(),
  emailEach: z.boolean(),
  overLimit: z.boolean(),
  dueDays: z.number().int().min(0).max(365),
  items: z.array(z.object({ name: z.string().trim().min(1).max(120), qty: billingItem.shape.qty, price: billingItem.shape.price, discount: billingItem.shape.discount })).min(1).max(100),
};
export const recurringInput = z.object({ ...settings, frequency: z.enum(FREQUENCIES), firstDate: day });
export const recurringChange = z.object(settings);

function parse<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.output<T> {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const [field, n, part] = r.error.issues[0]?.path ?? [];
  const names: Record<string, string> = { name: "Give it a name of up to 120 characters.", occurrences: "Enter how many invoices to make, from 1 to 600.", endDate: "Choose the last day.", firstDate: "Choose the date of the first invoice.", dueDays: "Enter the days allowed to pay, from 0 to 365.", frequency: "Choose how often." };
  if (field === "items" && typeof n === "number") throw badRequest(`Item ${n + 1}: ${part === "name" ? "enter a description of up to 120 characters" : part === "qty" ? "enter a quantity above zero" : part === "price" ? "enter a rate above zero" : "enter a discount from 0 to 100"}.`);
  throw badRequest(names[String(field)] ?? "Check the details and try again.");
}

const canManage = (ctx: WorkspaceContext) => ctx.permissions.has("TRANSACTION_CREATE") && ctx.permissions.has("TRANSACTION_VIEW");
const mayManage = (ctx: WorkspaceContext) => {
  if (!canManage(ctx)) throw forbidden("Recurring invoices need permission to view and create transactions.");
};
const TX = { maxWait: 10_000, timeout: 30_000 } as const;

/** An invoice's fields to repeat, or why it can't be. */
export async function repeatable(ctx: WorkspaceContext, transactionId: string): Promise<{ values: BillAlterValues; currency: string } | { problem: string }> {
  const t = await prisma.transaction.findFirst({
    where: { id: transactionId, workspaceId: ctx.workspace.id },
    select: { status: true, voucherType: true, foreignCurrency: true, partyLedger: { select: { isActive: true } }, posBill: { select: { transactionId: true } }, invoiceLines: { select: { serials: true, stockItem: { select: { serialNumbers: true, name: true } } } } },
  });
  if (!t) return { problem: "That invoice isn't in this workspace." };
  if (t.voucherType !== "SALES" || !t.invoiceLines.length) return { problem: "Only sales invoices made in Billing can be repeated." };
  if (t.status !== "POSTED") return { problem: "Post the invoice first, then repeat it." };
  if (t.posBill) return { problem: "Counter bills can't be repeated." };
  if (t.foreignCurrency) return { problem: "Foreign-currency invoices can't be repeated: their exchange rate changes each time." };
  if (!t.partyLedger?.isActive) return { problem: "The customer's ledger isn't in use any more." };
  const serial = t.invoiceLines.find((l) => l.serials.length || l.stockItem?.serialNumbers);
  if (serial) return { problem: `${serial.stockItem?.name ?? "An item"} is sold by serial number, so each invoice has to be entered with its own numbers.` };
  const values = await billAlterValues(ctx, transactionId);
  return values ? { values, currency: ctx.workspace.defaultCurrency } : { problem: "That invoice can't be repeated." };
}

function templateFrom(v: BillAlterValues): RecurringTemplate {
  return templateSchema.parse({
    party: v.party, account: v.account, taxAccount: v.taxAccount, gst: v.gst, rate: v.lines.find((l) => l.gstRate)?.gstRate || "0",
    registration: v.registration || undefined, place: v.place, partyGstin: v.partyGstin, partyAddress: v.partyAddress,
    shipToName: v.shipTo?.name, shipToGstin: v.shipTo?.gstin, shipToAddress: v.shipTo?.address, shipToState: v.shipTo?.state,
    tdsSection: v.tdsSection || undefined, tdsRate: v.tdsRate, supplyType: v.supply, lut: v.lut, exportCountry: v.exportCountry, overLimit: false,
    dueDays: Math.max(0, Math.min(365, Math.round((parseISODate(v.due).getTime() - parseISODate(v.date).getTime()) / 86_400_000))),
    items: v.lines.map((l) => ({ name: l.name, qty: l.qty, price: l.price, hsn: l.hsn, unit: l.unit, discount: l.discount, gstRate: l.gstRate, stockItem: l.stockItem || undefined, godown: l.godown || undefined, account: l.account || undefined })),
  });
}

/** What an invoice from this template comes to, before any TCS. */
export function templateTotal(t: RecurringTemplate): string {
  return money2(invoiceTotals(t.items.map((i) => ({ qty: i.qty, price: i.price, discount: i.discount || "0", gstRate: i.gstRate || t.rate })), t.lut ? "none" : t.gst).total);
}

const applyItems = (t: RecurringTemplate, items: z.output<typeof recurringChange>["items"]) => {
  if (items.length !== t.items.length) throw conflict("The items changed. Open it again and redo your changes.");
  return t.items.map((i, n) => ({ ...i, name: items[n].name, qty: items[n].qty, price: items[n].price, discount: items[n].discount || "" }));
};
const schedule = (r: Pick<RecurringInvoice, "firstDate" | "frequency" | "nextIndex" | "occurrences" | "endDate">) => ({ first: isoDate(r.firstDate), frequency: r.frequency as Frequency, index: r.nextIndex, occurrences: r.occurrences, end: r.endDate ? isoDate(r.endDate) : null });

export async function createRecurring(ctx: ServiceCtx, transactionId: string, raw: z.input<typeof recurringInput>) {
  mayManage(ctx);
  const v = parse(recurringInput, raw);
  const from = await repeatable(ctx, transactionId);
  if ("problem" in from) throw badRequest(from.problem);
  const template = templateFrom(from.values);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (v.firstDate < addDays(today, -366)) throw badRequest("The first invoice can't be more than a year ago.");
  if (v.endDate && v.endDate < v.firstDate) throw badRequest("The last day is before the first invoice.");
  const full = { ...template, items: applyItems(template, v.items), dueDays: v.dueDays, overLimit: v.overLimit };
  return prisma.$transaction(async (tx) => {
    const row = await tx.recurringInvoice.create({
      data: {
        workspaceId: ctx.workspace.id, name: v.name, partyId: template.party, template: full as Prisma.InputJsonValue, frequency: v.frequency,
        firstDate: parseISODate(v.firstDate), nextDate: parseISODate(v.firstDate), occurrences: v.occurrences, endDate: v.endDate ? parseISODate(v.endDate) : null,
        autoCreate: v.autoCreate, emailEach: v.emailEach, createdById: ctx.actor.id, createdByName: ctx.actor.name,
      },
    });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "RECURRING_INVOICE", entityId: row.id, action: "RECURRING_CREATED", after: { name: v.name, frequency: v.frequency, firstDate: v.firstDate, amount: templateTotal(full), automatic: v.autoCreate, emailed: v.emailEach }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return row;
  }, TX);
}

/** Locks one of the workspace's schedules for a change. */
async function locked(tx: Prisma.TransactionClient, ctx: WorkspaceContext, id: string) {
  await tx.$queryRaw`SELECT id FROM recurring_invoices WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  const row = await tx.recurringInvoice.findFirst({ where: { id, workspaceId: ctx.workspace.id } });
  if (!row) throw notFound("That recurring invoice isn't in this workspace.");
  return row;
}

/** Changes the next invoices. Whoever saves becomes the person the daily run makes them as. */
export async function changeRecurring(ctx: ServiceCtx, id: string, raw: z.input<typeof recurringChange>) {
  mayManage(ctx);
  const v = parse(recurringChange, raw);
  await prisma.$transaction(async (tx) => {
    const row = await locked(tx, ctx, id);
    if (row.status === "ENDED") throw conflict("This one has ended. Repeat an invoice to start a new one.");
    if (v.occurrences !== null && v.occurrences < row.nextIndex) throw badRequest(`${row.nextIndex} of its dates are already done. Enter that many or more, or end it.`);
    const before = readTemplate(row.template);
    const template = { ...before, items: applyItems(before, v.items), dueDays: v.dueDays, overLimit: v.overLimit };
    const next = nextRecurringDate({ ...schedule(row), occurrences: v.occurrences, end: v.endDate });
    await tx.recurringInvoice.update({
      where: { id },
      data: {
        name: v.name, template: template as Prisma.InputJsonValue, occurrences: v.occurrences, endDate: v.endDate ? parseISODate(v.endDate) : null, autoCreate: v.autoCreate, emailEach: v.emailEach,
        nextDate: next ? parseISODate(next) : null, ...(next ? {} : { status: "ENDED" }), lastError: null, lastErrorAt: null, createdById: ctx.actor.id, createdByName: ctx.actor.name,
      },
    });
    const facts = (name: string, t: RecurringTemplate, r: { occurrences: number | null; endDate: string | null; autoCreate: boolean; emailEach: boolean }) => ({ name, amount: templateTotal(t), items: t.items.map((i) => `${i.name} (${i.qty} × ${i.price}${i.discount ? `, less ${i.discount}%` : ""})`), dueDays: t.dueDays, ...r });
    await audit(tx, {
      workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "RECURRING_INVOICE", entityId: id, action: "RECURRING_CHANGED",
      before: facts(row.name, before, { occurrences: row.occurrences, endDate: row.endDate ? isoDate(row.endDate) : null, autoCreate: row.autoCreate, emailEach: row.emailEach }),
      after: facts(v.name, template, { occurrences: v.occurrences, endDate: v.endDate, autoCreate: v.autoCreate, emailEach: v.emailEach }), ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
  }, TX);
}

export async function setRecurringStatus(ctx: ServiceCtx, id: string, status: "ACTIVE" | "PAUSED" | "ENDED") {
  mayManage(ctx);
  await prisma.$transaction(async (tx) => {
    const row = await locked(tx, ctx, id);
    if (row.status === status) return;
    if (row.status === "ENDED") throw conflict("This one has ended. Repeat an invoice to start a new one.");
    await tx.recurringInvoice.update({ where: { id }, data: { status, ...(status === "ENDED" ? { nextDate: null } : {}), lastError: null, lastErrorAt: null } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "RECURRING_INVOICE", entityId: id, action: status === "ACTIVE" ? "RECURRING_RESUMED" : status === "PAUSED" ? "RECURRING_PAUSED" : "RECURRING_ENDED", before: { status: row.status }, after: { name: row.name, status }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  }, TX);
}

/** What the schedule looks like once the date at `index` is done. */
function advanced(row: RecurringInvoice) {
  const next = nextRecurringDate({ ...schedule(row), index: row.nextIndex + 1 });
  return { nextIndex: row.nextIndex + 1, nextDate: next ? parseISODate(next) : null, ...(next ? {} : { status: "ENDED" }), lastError: null, lastErrorAt: null };
}

/** Passes over the next date without an invoice. */
export async function skipRecurring(ctx: ServiceCtx, id: string, date: string) {
  mayManage(ctx);
  await prisma.$transaction(async (tx) => {
    const row = await locked(tx, ctx, id);
    if (row.status === "ENDED" || !row.nextDate || isoDate(row.nextDate) !== date) throw conflict("That date is already done. Refresh the page.");
    await tx.recurringInvoiceRun.create({ data: { workspaceId: ctx.workspace.id, recurringId: id, index: row.nextIndex, dueDate: row.nextDate, outcome: "SKIPPED", actorName: ctx.actor.name } });
    await tx.recurringInvoice.update({ where: { id }, data: advanced(row) });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "RECURRING_INVOICE", entityId: id, action: "RECURRING_SKIPPED", after: { name: row.name, date }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  }, TX);
}

/** Makes the invoice of a schedule's next date and moves the date on, together. Null when it isn't due (any more). */
async function makeNext(ctx: ServiceCtx, id: string, today: string, automatic: boolean) {
  return prisma.$transaction(async (tx) => {
    const row = await locked(tx, ctx, id);
    if (row.status !== "ACTIVE" || !row.nextDate || isoDate(row.nextDate) > today) return null;
    const { dueDays, items, ...t } = readTemplate(row.template);
    const date = isoDate(row.nextDate);
    const invoice = await saveBillIn(tx, ctx, {
      ...t, items: items.map((i) => ({ ...i, name: fillPlaceholders(i.name, date).slice(0, 120) })),
      date, due: addDays(date, dueDays), reference: "", payment: false, requestId: randomUUID(),
    });
    const run = await tx.recurringInvoiceRun.create({ data: { workspaceId: ctx.workspace.id, recurringId: id, index: row.nextIndex, dueDate: row.nextDate, outcome: "CREATED", transactionId: invoice.id, actorName: automatic ? `Daily run, as ${ctx.actor.name}` : ctx.actor.name } });
    await tx.recurringInvoice.update({ where: { id }, data: advanced(row) });
    return { invoice, run, row };
  }, TX);
}

/** Emails a new invoice to the customer's address, and says on the run what happened. */
async function emailNew(ctx: ServiceCtx, made: NonNullable<Awaited<ReturnType<typeof makeNext>>>): Promise<string> {
  const party = await prisma.account.findUniqueOrThrow({ where: { id: made.row.partyId }, select: { email: true } });
  let note: string;
  if (made.invoice.status !== "POSTED") note = "Not emailed: it waits for approval";
  else if (!party.email) note = "Not emailed: the customer's ledger has no email address";
  else
    try {
      const r = await emailDocument(ctx, made.invoice.id, { to: party.email });
      note = r.status === "FAILED" ? "Email failed. Send it from the invoice." : r.status === "SENT" ? `Emailed to ${r.to}` : "Not emailed: email isn't set up on this site";
    } catch (e) {
      note = `Not emailed: ${e instanceof ApiError ? e.message : "something went wrong. Send it from the invoice."}`;
    }
  await prisma.recurringInvoiceRun.update({ where: { id: made.run.id }, data: { note: note.slice(0, 500) } });
  return note;
}

/** What stopped an invoice, in words for the list. */
function reason(e: unknown): string {
  const closed = e instanceof Error ? /Posting period closed through (\d{4}-\d{2}-\d{2})/.exec(e.message)?.[1] : null;
  if (closed) return `The books are closed through ${formatDate(closed)}. Skip this date, or reopen the period.`;
  if (e instanceof ApiError) return e.message.replace(/Tick "Go over the credit limit" to save it anyway\.?/, "Allow it in this recurring invoice, or raise the limit.");
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025") return "A ledger it uses is no longer in use. End it and repeat a current invoice.";
  console.error("[recurring] Unhandled error", e);
  reportProblem({ source: "JOB", error: e, doing: "Recurring invoice" });
  return "Something went wrong and no invoice was made. Try again.";
}

export type RecurringResult = { made: { id: string; number: string; name: string; note: string | null }[]; problems: { name: string; message: string }[]; more: boolean };

/** Makes every invoice due by today for the given schedules, oldest date first in each, within a time budget. */
async function makeDue(ctx: ServiceCtx, rows: { id: string; name: string; emailEach: boolean }[], opts: { automatic: boolean; until: number }): Promise<RecurringResult> {
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const result: RecurringResult = { made: [], problems: [], more: false };
  for (const r of rows) {
    for (;;) {
      if (Date.now() > opts.until) return { ...result, more: true };
      let made: Awaited<ReturnType<typeof makeNext>>;
      try {
        made = await makeNext(ctx, r.id, today, opts.automatic);
      } catch (e) {
        const message = reason(e);
        await prisma.recurringInvoice.updateMany({ where: { id: r.id, workspaceId: ctx.workspace.id }, data: { lastError: message.slice(0, 500), lastErrorAt: new Date() } });
        result.problems.push({ name: r.name, message });
        break;
      }
      if (!made) break;
      const note = r.emailEach ? await emailNew(ctx, made) : null;
      result.made.push({ id: made.invoice.id, number: made.invoice.invoiceNumber ?? String(made.invoice.number), name: r.name, note });
    }
  }
  return result;
}

/** The button: every invoice due by today, or only one schedule's, made by the person who asks. */
export async function createDueInvoices(ctx: ServiceCtx, only?: string, budgetMs = 40_000): Promise<RecurringResult> {
  mayManage(ctx);
  const until = Date.now() + budgetMs;
  const today = parseISODate(todayInTimeZone(ctx.workspace.timeZone));
  const rows = await prisma.recurringInvoice.findMany({ where: { workspaceId: ctx.workspace.id, status: "ACTIVE", nextDate: { lte: today }, ...(only ? { id: only } : {}) }, select: { id: true, name: true, emailEach: true }, orderBy: [{ nextDate: "asc" }, { createdAt: "asc" }] });
  return makeDue(ctx, rows, { automatic: false, until });
}

/**
 * The daily run: the due invoices of every schedule set to make them by itself, each as the person who last
 * saved it, with the permissions that person has now.
 */
export async function runRecurringInvoices(now = new Date(), budgetMs = 60_000) {
  const until = Date.now() + budgetMs;
  // Tomorrow in UTC covers workspaces already on the next day; each one's own date is checked again below.
  const rows = await prisma.recurringInvoice.findMany({
    where: { status: "ACTIVE", autoCreate: true, nextDate: { lte: new Date(now.getTime() + 86_400_000) }, workspace: { status: "ACTIVE" } },
    select: { id: true, name: true, emailEach: true, workspaceId: true, createdById: true, nextDate: true, workspace: { select: { name: true, timeZone: true } } },
    orderBy: [{ workspaceId: "asc" }, { nextDate: "asc" }, { createdAt: "asc" }],
  });
  const groups = new Map<string, typeof rows>();
  for (const r of rows.filter((x) => isoDate(x.nextDate!) <= todayInTimeZone(x.workspace.timeZone, now))) groups.set(`${r.workspaceId}|${r.createdById}`, [...(groups.get(`${r.workspaceId}|${r.createdById}`) ?? []), r]);
  const results: { workspace: string; made: number; problems: number; skipped?: boolean }[] = [];
  for (const mine of groups.values()) {
    const { workspaceId, createdById, workspace } = mine[0];
    if (Date.now() > until) {
      results.push({ workspace: workspace.name, made: 0, problems: 0, skipped: true });
      continue;
    }
    const user = await prisma.user.findUnique({ where: { id: createdById }, include: { mfaCredential: { select: { enabledAt: true } } } });
    const access = user && (await loadWorkspaceContext({ id: user.id, seq: user.seq, email: user.email, name: user.name, platformRole: user.platformRole, status: user.status, mfaEnabled: Boolean(user.mfaCredential?.enabledAt) }, workspaceId));
    if (!access?.ok || !canManage(access.ctx)) {
      const message = "The person it is made as can no longer create invoices here. Open it and save it to make them under your name.";
      await prisma.recurringInvoice.updateMany({ where: { id: { in: mine.map((r) => r.id) } }, data: { lastError: message, lastErrorAt: now } });
      results.push({ workspace: workspace.name, made: 0, problems: mine.length });
      continue;
    }
    const r = await makeDue(access.ctx, mine, { automatic: true, until });
    results.push({ workspace: workspace.name, made: r.made.length, problems: r.problems.length, ...(r.more ? { skipped: true } : {}) });
  }
  return results;
}

export type RecurringRow = {
  id: string; name: string; party: string; frequency: Frequency; nextDate: string | null; due: number; amount: string; status: string; autoCreate: boolean; emailEach: boolean;
  lastError: string | null; done: number; occurrences: number | null; endDate: string | null; createdByName: string;
};

export async function listRecurring(workspaceId: string, today: string): Promise<RecurringRow[]> {
  const rows = await prisma.recurringInvoice.findMany({ where: { workspaceId }, include: { party: { select: { name: true } } }, orderBy: [{ status: "asc" }, { nextDate: "asc" }, { name: "asc" }] });
  return rows.map((r) => ({
    id: r.id, name: r.name, party: r.party.name, frequency: r.frequency as Frequency, nextDate: r.nextDate ? isoDate(r.nextDate) : null,
    due: r.status === "ACTIVE" ? datesDue(schedule(r), today).length : 0, amount: templateTotal(readTemplate(r.template)), status: r.status, autoCreate: r.autoCreate, emailEach: r.emailEach,
    lastError: r.lastError, done: r.nextIndex, occurrences: r.occurrences, endDate: r.endDate ? isoDate(r.endDate) : null, createdByName: r.createdByName,
  }));
}

/** How many invoices are waiting to be made, for the dashboard and the billing page. */
export const dueRecurringCount = (workspaceId: string, today: string) =>
  prisma.recurringInvoice.count({ where: { workspaceId, status: "ACTIVE", nextDate: { lte: parseISODate(today) } } });

export async function loadRecurring(workspaceId: string, id: string, today: string) {
  const r = await prisma.recurringInvoice.findFirst({
    where: { id, workspaceId },
    include: { party: { select: { id: true, name: true, email: true, creditLimit: true } }, runs: { orderBy: { index: "desc" }, take: 100, include: { transaction: { select: { id: true, invoiceNumber: true, number: true, status: true, amount: true } } } } },
  });
  if (!r) return null;
  const s = schedule(r);
  const template = readTemplate(r.template);
  const upcoming: string[] = [];
  if (r.status !== "ENDED") for (let i = r.nextIndex; upcoming.length < 6; i++) {
    const d = nextRecurringDate({ ...s, index: i });
    if (!d) break;
    upcoming.push(d);
  }
  return {
    id: r.id, name: r.name, party: { id: r.party.id, name: r.party.name, email: r.party.email, limited: r.party.creditLimit !== null }, frequency: s.frequency, status: r.status, autoCreate: r.autoCreate, emailEach: r.emailEach,
    firstDate: s.first, nextDate: r.nextDate ? isoDate(r.nextDate) : null, due: r.status === "ACTIVE" ? datesDue(s, today).length : 0, done: r.nextIndex, occurrences: r.occurrences, endDate: s.end, lastError: r.lastError, createdByName: r.createdByName,
    template, amount: templateTotal(template), upcoming,
    runs: r.runs.map((x) => ({ id: x.id, dueDate: isoDate(x.dueDate), outcome: x.outcome, note: x.note, actorName: x.actorName, invoice: x.transaction && { id: x.transaction.id, number: x.transaction.invoiceNumber ?? `#${x.transaction.number}`, status: x.transaction.status as string, amount: money2(dec(x.transaction.amount)) } })),
  };
}
export type RecurringDetail = NonNullable<Awaited<ReturnType<typeof loadRecurring>>>;
