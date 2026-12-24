/**
 * Quotations, sales and purchase orders, delivery notes and receipt notes.
 * None of them touch the ledger. Each line remembers the line it came from, so
 * an order knows what is still to be delivered or invoiced, and a delivery note
 * what is still to be billed. Delivery and receipt notes move stock (stock.ts);
 * an invoice or bill made from one then doesn't move it again.
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate, parseISODate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { ServiceCtx } from "./transactions";
import { nextDocumentNumber, billingItem } from "./billing";
import { states, validGstin } from "./gst-india";
import { financialYearOf, formatDocumentNumber, invoiceTotals, type GstMode } from "./invoice-math";
import { resolveStockLines } from "./stock-lines";
import { assignBatches } from "./batches";
import { checkSerials } from "./serials";
import { isTradeKind, TARGET_LABEL, TRADE, TRADE_KINDS, TRADE_PREFIX_FIELD, type TradeKind, type TradeTarget } from "./trade-kinds";
import { claimSourceLines, takenQuantities, takenSerials } from "./trade-links";
import { NO_SHIP_TO, readShipTo, shipToFields, shipToOf, type ShipTo } from "./ship-to";

// ───────────────────────────── Progress ─────────────────────────────

type Progress = "none" | "part" | "all";
function progressOf(lines: { quantity: Prisma.Decimal | Decimal; taken: Decimal }[]): Progress {
  const done = lines.filter((l) => l.taken.gte(dec(l.quantity))).length;
  if (done === lines.length) return "all";
  return lines.some((l) => l.taken.gt(0)) ? "part" : "none";
}

/** The word shown for a document's state. */
export function statusText(kind: TradeKind, status: string, progress: Progress, dueDate: Date | null, today: string) {
  if (status === "CANCELLED") return { text: "Cancelled", tone: "muted" as const };
  if (status === "CLOSED") return { text: "Closed", tone: "muted" as const };
  const [none, part, all] = TRADE[kind].progress;
  if (progress === "all") return { text: all, tone: "success" as const };
  if (progress === "part") return { text: part, tone: "warning" as const };
  if (kind === "QUOTATION" && dueDate && isoDate(dueDate) < today) return { text: "Expired", tone: "muted" as const };
  return { text: none, tone: "info" as const };
}

// ───────────────────────────── Saving ─────────────────────────────

const optional = <T extends z.ZodTypeAny>(schema: T) => z.union([schema, z.literal("")]).optional();
export const tradeInput = z.object({
  kind: z.enum(TRADE_KINDS),
  party: z.string().min(1),
  date: z.string(),
  due: z.string().optional(),
  reference: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(1000).optional(),
  gst: z.enum(["none", "local", "interstate"]),
  registration: z.string().optional(),
  place: optional(z.string().regex(/^\d{2}$/)),
  partyGstin: optional(z.string().trim().toUpperCase()),
  partyAddress: z.string().trim().max(400).optional(),
  /** Sales documents: where the goods go, when not to the customer's address. */
  ...shipToFields,
  items: z.array(billingItem.extend({ sourceLine: z.string().optional() })).min(1).max(100),
  requestId: z.string().uuid(),
});

function closedThrough(tx: Tx, workspaceId: string) {
  return tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`.then(
    ([s]) => (s?.closedThrough ? isoDate(s.closedThrough) : null),
  );
}

export async function saveTradeDocument(ctx: ServiceCtx, raw: z.input<typeof tradeInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Quotations and orders need permission to create transactions.");
  const v = tradeInput.parse(raw);
  const info = TRADE[v.kind];
  const workspaceId = ctx.workspace.id;
  const date = isoDate(parseISODate(v.date));
  const due = info.due && v.due ? isoDate(parseISODate(v.due)) : null;
  if (due && due < date) throw badRequest(`${info.due} must be on or after the date.`);
  if (v.partyGstin && !validGstin(v.partyGstin)) throw badRequest("The customer or supplier GSTIN isn't valid. Check all 15 characters.");
  if (v.place && !Object.hasOwn(states, v.place)) throw badRequest("Choose the place of supply.");

  return prisma.$transaction(async (tx) => {
    const done = await tx.tradeDocument.findUnique({ where: { requestId: v.requestId } });
    if (done) {
      if (done.workspaceId !== workspaceId) throw conflict("This form was already used. Reload the page.");
      return done;
    }
    // Stock moves with delivery and receipt notes, so they respect the period lock.
    if (info.stock !== 0) {
      const closed = await closedThrough(tx, workspaceId);
      if (closed && date <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}. Use a later date.`);
    }
    const party = await tx.account.findFirst({ where: { id: v.party, workspaceId, isActive: true } });
    const customer = party && party.type === "ASSET" && (party.partyType === "DEBTOR" || party.subtype === "RECEIVABLE");
    const supplier = party && party.type === "LIABILITY" && (party.partyType === "CREDITOR" || party.subtype === "PAYABLE");
    if (!party || (info.sale ? !customer : !supplier)) throw badRequest(info.sale ? "Choose a customer ledger." : "Choose a supplier ledger.");
    const ship = info.sale ? readShipTo(v, party.name) : { columns: NO_SHIP_TO };
    if ("problem" in ship) throw badRequest(ship.problem);

    const registration = v.registration ? await tx.gstRegistration.findFirst({ where: { id: v.registration, workspaceId } }) : null;
    if (v.registration && !registration) throw badRequest("Choose one of your GST registrations.");
    const partyGstin = v.partyGstin || party.gstin || null;
    if (registration && partyGstin === registration.gstin) throw badRequest("The customer or supplier GSTIN is the same as yours.");
    const ledgerState = party.state && Object.hasOwn(states, party.state) ? party.state : null;
    const partyState = partyGstin ? partyGstin.slice(0, 2) : ledgerState;
    const place = v.place || (info.sale ? partyState : registration?.gstin.slice(0, 2)) || null;

    const stock = await resolveStockLines(tx, workspaceId, v.items);
    // Notes that move stock must say which godown; orders and quotations don't.
    const items = v.items.map((i, n) => ({ ...i, gstRate: v.gst === "none" ? "0" : i.gstRate || "0", unit: stock[n]?.unit ?? (i.unit || "NOS"), unitFactor: stock[n]?.factor ?? "1" }));
    const sources = await claimSourceLines(tx, workspaceId, v.kind, party.id, items.map((i, n) => ({ sourceLine: i.sourceLine || undefined, qty: i.qty, stockItemId: stock[n]?.stockItemId ?? null, unit: stock[n]?.unit })));
    const totals = invoiceTotals(items.map((i) => ({ qty: i.qty, price: i.price, discount: i.discount || "0", gstRate: i.gstRate })), v.gst as GstMode);
    totals.lines.forEach((l, n) => {
      if (!l.taxable.gt(0)) throw badRequest(`Line ${n + 1}: the value must round to more than zero.`);
    });
    const sourceDocs = [...new Set(sources.filter(Boolean).map((s) => s!.documentId))];
    // Delivery and receipt notes of items kept in batches: the batch each line takes out or brings in.
    const batchIds = info.stock !== 0
      ? await assignBatches(tx, workspaceId, date, items.map((i, n) => stock[n] ? { itemId: stock[n]!.stockItemId, godownId: stock[n]!.godownId, qty: dec(i.qty).times(dec(i.unitFactor)), inward: info.stock > 0, input: { batch: i.batch, expiry: i.expiry, mfg: i.mfg } } : null), { selling: info.stock < 0 })
      : items.map(() => null);
    const serialSets = info.stock !== 0
      ? await checkSerials(tx, workspaceId, date, items.map((i, n) => stock[n] ? { itemId: stock[n]!.stockItemId, godownId: stock[n]!.godownId, qty: dec(i.qty).times(dec(i.unitFactor)), inward: info.stock > 0, serials: i.serials ?? "" } : null))
      : items.map(() => []);

    const taken = async (n: string) => Boolean(await tx.tradeDocument.findFirst({ where: { workspaceId, kind: v.kind, number: n }, select: { id: true } }));
    const number = await nextDocumentNumber(tx, workspaceId, v.kind, date, ctx.workspace.fyStartMonth, await tradePrefix(tx, workspaceId, v.kind), taken);
    const doc = await tx.tradeDocument.create({
      data: {
        workspaceId, kind: v.kind, number, date: parseISODate(date), dueDate: due ? parseISODate(due) : null,
        partyId: party.id, partyName: party.name.slice(0, 160), partyGstin, partyAddress: (v.partyAddress || party.address || null)?.slice(0, 400) ?? null,
        ...ship.columns, placeOfSupply: place, gstRegistrationId: registration?.id ?? null, gstMode: v.gst, reference: v.reference || null, notes: v.notes || null,
        taxableAmount: money2(totals.taxable), taxAmount: money2(totals.tax), totalAmount: money2(totals.total),
        sourceId: sourceDocs.length === 1 ? sourceDocs[0] : null, requestId: v.requestId, createdById: ctx.actor.id!, createdByName: ctx.actor.name,
        lines: {
          create: items.map((i, n) => ({
            workspaceId, lineNo: n + 1, description: i.name, hsnCode: i.hsn || null, quantity: i.qty, unit: i.unit, unitFactor: i.unitFactor, rate: i.price, discountPct: i.discount || "0",
            gstRate: i.gstRate, taxableValue: money2(totals.lines[n].taxable), taxAmount: money2(totals.lines[n].total.minus(totals.lines[n].taxable)),
            stockItemId: stock[n]?.stockItemId ?? null, godownId: info.stock !== 0 ? (stock[n]?.godownId ?? null) : null, sourceLineId: sources[n]?.id ?? null, batchId: batchIds[n], serials: serialSets[n] ?? [],
          })),
        },
      },
    });
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "TRADE_DOCUMENT", entityId: doc.id, action: "CREATED",
      after: { kind: v.kind, number, date, party: party.name, total: money2(totals.total), from: sourceDocs },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return doc;
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** What follows a document: other documents and invoices made from its lines. */
async function followers(db: Tx, documentId: string) {
  const [docs, invoices] = await Promise.all([
    db.tradeDocument.findMany({ where: { lines: { some: { sourceLine: { documentId } } } }, select: { id: true, kind: true, number: true, date: true, status: true, totalAmount: true }, orderBy: { createdAt: "asc" } }),
    db.transaction.findMany({
      where: { invoiceLines: { some: { sourceLine: { documentId } } } },
      select: { id: true, voucherType: true, invoiceNumber: true, reference: true, number: true, date: true, status: true, amount: true, createdById: true, workspaceId: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return { docs, invoices };
}

async function lockDocument(tx: Tx, workspaceId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM trade_documents WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const doc = await tx.tradeDocument.findFirst({ where: { id, workspaceId } });
  if (!doc) throw notFound("Document not found.");
  return doc;
}

/** Cancels a document nothing has been made from yet. */
export async function cancelTradeDocument(ctx: ServiceCtx, id: string, reason: string) {
  const why = reason.trim();
  if (why.length < 3) throw badRequest("Give a reason for cancelling it.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const closed = await closedThrough(tx, workspaceId);
    const doc = await lockDocument(tx, workspaceId, id);
    const own = doc.createdById === ctx.actor.id && ctx.permissions.has("TRANSACTION_CREATE");
    if (!own && !ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Only whoever made it, or someone who can reverse transactions, can cancel this.");
    const kind = doc.kind as TradeKind;
    if (doc.status === "CANCELLED") throw conflict(`This ${TRADE[kind].label.toLowerCase()} is already cancelled.`);
    if (TRADE[kind].stock !== 0 && closed && isoDate(doc.date) <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}, so this can't be cancelled.`);
    const after = await followers(tx, id);
    const live = [...after.docs.filter((d) => d.status !== "CANCELLED").map((d) => d.number), ...after.invoices.filter((t) => !["REVERSED", "REJECTED"].includes(t.status)).map((t) => t.invoiceNumber ?? t.reference ?? `TXN-${t.number}`)];
    if (live.length) throw conflict(`${live.join(", ")} ${live.length === 1 ? "was" : "were"} made from it. Cancel or reverse ${live.length === 1 ? "that" : "those"} first.`);
    const updated = await tx.tradeDocument.update({ where: { id }, data: { status: "CANCELLED", closedAt: new Date(), closedBy: ctx.actor.name, closeReason: why.slice(0, 400) } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TRADE_DOCUMENT", entityId: id, action: "CANCELLED", reason: why, before: { status: doc.status }, after: { status: "CANCELLED" }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return updated;
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** Closes an order or quotation that won't be followed any further, or opens it again. */
export async function setTradeDocumentClosed(ctx: ServiceCtx, id: string, close: boolean, reason = "") {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Closing documents needs permission to create transactions.");
  const why = reason.trim();
  if (close && why.length < 3) throw badRequest("Say why it's being closed, e.g. the customer cancelled the rest.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const doc = await lockDocument(tx, workspaceId, id);
    if (doc.status === "CANCELLED") throw conflict("This document is cancelled.");
    if (close === (doc.status === "CLOSED")) throw conflict(close ? "It's already closed." : "It's already open.");
    const updated = await tx.tradeDocument.update({
      where: { id },
      data: close ? { status: "CLOSED", closedAt: new Date(), closedBy: ctx.actor.name, closeReason: why.slice(0, 400) } : { status: "OPEN", closedAt: null, closedBy: null, closeReason: null },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TRADE_DOCUMENT", entityId: id, action: close ? "CLOSED" : "REOPENED", reason: why || undefined, before: { status: doc.status }, after: { status: updated.status }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return updated;
  }, { maxWait: 10_000, timeout: 30_000 });
}

// ───────────────────────────── Reading ─────────────────────────────

export async function listTradeDocuments(workspaceId: string, kind: TradeKind, show: "open" | "all", today: string) {
  const docs = await prisma.tradeDocument.findMany({
    where: { workspaceId, kind, ...(show === "open" ? { status: "OPEN" } : {}) },
    include: { lines: { select: { id: true, quantity: true } } },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: 200,
  });
  const taken = await takenQuantities(prisma, docs.flatMap((d) => d.lines.map((l) => l.id)));
  const rows = docs.map((d) => {
    const progress = progressOf(d.lines.map((l) => ({ quantity: l.quantity, taken: taken.get(l.id) ?? dec(0) })));
    return { ...d, progress, state: statusText(kind, d.status, progress, d.dueDate, today) };
  });
  // "Open" means still waiting on something.
  return show === "open" ? rows.filter((r) => r.progress !== "all") : rows;
}

export async function loadTradeDocument(ctx: WorkspaceContext, id: string, today: string) {
  const doc = await prisma.tradeDocument.findFirst({
    where: { id, workspaceId: ctx.workspace.id },
    include: {
      lines: { orderBy: { lineNo: "asc" }, include: { godown: { select: { name: true } }, stockItem: { select: { name: true } }, sourceLine: { select: { documentId: true } } } },
      source: { select: { id: true, kind: true, number: true, date: true } },
      gstRegistration: true,
      party: { select: { name: true, gstin: true, state: true, address: true, email: true, phone: true } },
    },
  });
  if (!doc || !isTradeKind(doc.kind)) return null;
  const taken = await takenQuantities(prisma, doc.lines.map((l) => l.id));
  const lines = doc.lines.map((l) => {
    const t = taken.get(l.id) ?? dec(0);
    return { ...l, taken: t, left: Decimal.max(dec(l.quantity).minus(t), 0) };
  });
  const progress = progressOf(lines);
  const after = await followers(prisma, doc.id);
  return { ...doc, kind: doc.kind as TradeKind, lines, progress, state: statusText(doc.kind as TradeKind, doc.status, progress, doc.dueDate, today), followers: after };
}

export type TradeDocumentView = NonNullable<Awaited<ReturnType<typeof loadTradeDocument>>>;

/** Everything a form needs to start a document, invoice or bill from an earlier document. */
export type Prefill = {
  source: { id: string; kind: TradeKind; number: string; stockMoved: boolean };
  party: string; partyGstin: string; place: string; registration: string; gst: GstMode; reference: string;
  /** Sales: where the goods go, when not to the customer's address. */
  shipTo: ShipTo | null;
  lines: { sourceLine: string; name: string; hsn: string; unit: string; qty: string; price: string; discount: string; gstRate: string; stockItem: string; godown: string; /** Serial numbers on the line not billed yet. */ serials?: string }[];
};

export async function prefillFrom(ctx: WorkspaceContext, id: string, target: TradeTarget): Promise<{ prefill: Prefill } | { problem: string } | null> {
  const doc = await loadTradeDocument(ctx, id, isoDate(new Date()));
  if (!doc) return null;
  const info = TRADE[doc.kind];
  if (doc.status !== "OPEN") return { problem: `${info.label} ${doc.number} is ${doc.status === "CLOSED" ? "closed" : "cancelled"}.` };
  if (!info.targets.includes(target)) return { problem: `A ${TARGET_LABEL[target]} can't be made from a ${info.label.toLowerCase()}.` };
  const open = doc.lines.filter((l) => l.left.gt(0));
  if (!open.length) return { problem: `Everything on ${info.label.toLowerCase()} ${doc.number} has already been taken forward.` };
  const n = (v: Prisma.Decimal | Decimal) => dec(v).toString();
  const billed = await takenSerials(prisma, open.map((l) => l.id));
  const serialsLeft = (l: (typeof open)[number]) => l.serials.filter((s) => !billed.get(l.id)?.has(s)).join(", ");
  return {
    prefill: {
      source: { id: doc.id, kind: doc.kind, number: doc.number, stockMoved: info.stock !== 0 },
      party: doc.partyId, partyGstin: doc.partyGstin ?? "", place: doc.placeOfSupply ?? "", registration: doc.gstRegistrationId ?? "", gst: doc.gstMode as GstMode,
      reference: "",
      shipTo: shipToOf(doc),
      lines: open.map((l) => ({
        sourceLine: l.id, name: l.description, hsn: l.hsnCode ?? "", unit: l.unit, qty: n(l.left), price: n(l.rate), discount: dec(l.discountPct).gt(0) ? n(l.discountPct) : "",
        gstRate: n(l.gstRate), stockItem: l.stockItemId ?? "", godown: l.godownId ?? "", serials: serialsLeft(l),
      })),
    },
  };
}

/** The number the next document of a kind would get, for a form's placeholder. */
export async function previewTradeNumber(workspaceId: string, kind: TradeKind, isoDay: string, fyStartMonth: number) {
  const fy = financialYearOf(isoDay, fyStartMonth);
  const [series, prefix] = await Promise.all([
    prisma.documentSeries.findUnique({ where: { workspaceId_kind_financialYear: { workspaceId, kind, financialYear: fy } } }),
    tradePrefix(prisma, workspaceId, kind),
  ]);
  return formatDocumentNumber(prefix, fy, series?.nextNumber ?? 1, fyStartMonth);
}

/** The prefix a kind of document is numbered with, from the invoice details in Settings. */
export async function tradePrefix(db: Tx, workspaceId: string, kind: TradeKind) {
  const profile = await db.invoiceProfile.findUnique({ where: { workspaceId }, select: { [TRADE_PREFIX_FIELD[kind]]: true } });
  return (profile as Record<string, string> | null)?.[TRADE_PREFIX_FIELD[kind]] ?? TRADE[kind].prefix;
}
