/**
 * Supplier bills waiting to be entered: photos and PDFs added to a tray, read by the AI service when it is
 * set up, and turned into a filled-in bill form. Saving the bill attaches the file to its voucher and takes
 * it off the tray. The file's fingerprint stays, so the same file can't be entered twice.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { codeFor, unitOf } from "@/lib/import/masters";
import { BillReadError, billReaderReady, readBill, type BillFileType } from "@/lib/ai/bill-reader";
import { chargesGst, compareTotal, formLines, matchItem, matchSupplier, plainText, sameNumber, type BillReading } from "./bill-reading";
import { BILL_LEDGERS, saveBillIn, type billingInput } from "./billing";
import { registrations as listRegistrations } from "./gst-register";
import { states, validGstin } from "./gst-india";
import { gstModeFor, type GstMode } from "./invoice-math";
import type { ServiceCtx } from "./transactions";

/** Vercel rejects request and response bodies over 4.5 MB. */
export const MAX_SCAN_BYTES = 4 * 1024 * 1024;
/** Files waiting at once: they sit in the database until entered. */
export const MAX_WAITING = 200;

type Stored = { read: BillReading | null; /** The supplier's wording for our stock items, from how the bill was saved. */ learned?: Record<string, string> };
const stored = (json: Prisma.JsonValue | null): Stored => (json && typeof json === "object" && !Array.isArray(json) ? (json as unknown as Stored) : { read: null });

/** What the file really is, from its first bytes: the name and the browser's word aren't trusted. */
export function fileTypeOf(b: Uint8Array): BillFileType | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, Math.min(b.length, 1024)).includes("%PDF-")) return "application/pdf";
  return null;
}

/** People who can't see everyone's transactions see only the files they added. */
const mine = (ctx: ServiceCtx) => (ctx.permissions.has("TRANSACTION_VIEW") ? {} : { createdById: ctx.actor.id! });
function requireCreate(ctx: ServiceCtx) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Adding bills needs permission to create transactions.");
}

export async function addScan(ctx: ServiceCtx, file: { name: string; bytes: Uint8Array }) {
  requireCreate(ctx);
  const workspaceId = ctx.workspace.id;
  if (!file.bytes.length || file.bytes.length > MAX_SCAN_BYTES) throw badRequest("Each file can be up to 4 MB.");
  const contentType = fileTypeOf(file.bytes);
  if (!contentType) throw badRequest("Add a photo (JPEG, PNG or WebP) or a PDF.");
  const digest = createHash("sha256").update(file.bytes).digest("hex");
  const name = file.name.split(/[\\/]/).pop()?.trim().slice(0, 200) || "bill";
  const before = await prisma.billScan.findUnique({ where: { workspaceId_digest: { workspaceId, digest } }, select: { name: true, status: true, transaction: { select: { number: true, invoiceNumber: true } } } });
  if (before) {
    throw conflict(before.status !== "ENTERED" ? `This file is already waiting here, as ${before.name}.`
      : before.transaction ? `This file was already entered, as ${before.transaction.invoiceNumber ? `bill ${before.transaction.invoiceNumber}` : `voucher ${before.transaction.number}`}.` : "This file was already entered.");
  }
  if ((await prisma.billScan.count({ where: { workspaceId, status: { not: "ENTERED" } } })) >= MAX_WAITING) throw conflict(`${MAX_WAITING} bills are already waiting. Enter some of them first.`);
  return prisma.$transaction(async (tx) => {
    const scan = await tx.billScan.create({
      data: { workspaceId, name, contentType, size: file.bytes.length, digest, data: Buffer.from(file.bytes), createdById: ctx.actor.id!, createdByName: ctx.actor.name },
      select: { id: true, name: true },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "BILL_SCAN", entityId: scan.id, action: "ADDED", after: { name, digest }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return scan;
  });
}

const LIST = { id: true, name: true, contentType: true, size: true, status: true, reading: true, problem: true, createdByName: true, createdAt: true } satisfies Prisma.BillScanSelect;

export async function waitingScans(ctx: ServiceCtx) {
  const rows = await prisma.billScan.findMany({ where: { workspaceId: ctx.workspace.id, status: { not: "ENTERED" }, ...mine(ctx) }, orderBy: { createdAt: "asc" }, select: LIST });
  return rows.map(({ reading, ...r }) => {
    const read = stored(reading).read;
    return { ...r, read: read ? { supplier: read.supplierName, number: read.billNumber, date: read.billDate, total: read.total } : null };
  });
}
export type WaitingScan = Awaited<ReturnType<typeof waitingScans>>[number];
export const waitingCount = (ctx: ServiceCtx) => prisma.billScan.count({ where: { workspaceId: ctx.workspace.id, status: { not: "ENTERED" }, ...mine(ctx) } });

export async function scanFile(ctx: ServiceCtx, id: string) {
  const scan = await prisma.billScan.findFirst({ where: { id, workspaceId: ctx.workspace.id, ...mine(ctx) }, select: { name: true, contentType: true, data: true } });
  if (!scan?.data) throw notFound("File not found.");
  return { name: scan.name, contentType: scan.contentType, data: scan.data };
}

/** Sends the file to the AI service and keeps what it read. A failure is kept too, to show on the tray. */
export async function readScan(ctx: ServiceCtx, id: string) {
  requireCreate(ctx);
  if (!billReaderReady()) throw badRequest("Reading bills isn't set up on this site.");
  const where = { id, workspaceId: ctx.workspace.id, status: { not: "ENTERED" } };
  const scan = await prisma.billScan.findFirst({ where: { ...where, ...mine(ctx) }, select: { data: true, contentType: true } });
  if (!scan?.data) throw notFound("This bill isn't waiting any more.");
  let data: Prisma.BillScanUpdateManyMutationInput;
  try {
    const read = await readBill({ data: scan.data, contentType: scan.contentType as BillFileType }, todayInTimeZone(ctx.workspace.timeZone));
    data = { status: "READ", reading: { read } satisfies Stored as unknown as Prisma.InputJsonValue, problem: null, readAt: new Date() };
  } catch (e) {
    if (!(e instanceof BillReadError)) throw e;
    data = { status: "FAILED", reading: Prisma.DbNull, problem: e.message.slice(0, 300), readAt: new Date() };
  }
  await prisma.billScan.updateMany({ where, data });
  return { status: data.status as string, problem: (data.problem as string | null) ?? null };
}

export async function removeScan(ctx: ServiceCtx, id: string) {
  requireCreate(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const scan = await tx.billScan.findFirst({ where: { id, workspaceId, status: { not: "ENTERED" }, ...mine(ctx) }, select: { id: true, name: true, digest: true } });
    if (!scan) throw notFound("This bill isn't waiting any more.");
    await tx.billScan.deleteMany({ where: { id, status: { not: "ENTERED" } } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "BILL_SCAN", entityId: id, action: "REMOVED", before: { name: scan.name, digest: scan.digest }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return scan.name;
  });
}

// ───────────────────────────── The form it fills in ─────────────────────────────

export type ScanLine = { name: string; hsn: string; unit: string; qty: string; price: string; discount: string; gstRate: string; stockItem: string; batch: string; expiry: string; /** The bill's own wording, to remember which stock item it means. */ text: string };
/** What the bill form starts with. Empty fields are for the user to fill in. */
export type ScanPrefill = {
  id: string; party: string; partyGstin: string; partyAddress: string; place: string; registration: string; gst: GstMode;
  reference: string; date: string; due: string; account: string; roundOff: string; rcm: boolean; lines: ScanLine[];
  /** The total printed on the bill, to compare with. */ printedTotal: string;
};
export type ScanCheck = { tone: "warning" | "info"; text: string; href?: string };
export type NewSupplier = { code: string; name: string; gstin: string; pan: string; state: string; address: string; phone: string; email: string };

export async function openScan(ctx: ServiceCtx, id: string) {
  const workspaceId = ctx.workspace.id;
  const scan = await prisma.billScan.findFirst({ where: { id, workspaceId, ...mine(ctx) }, select: { ...LIST, transactionId: true } });
  if (!scan) return null;
  const read = stored(scan.reading).read;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const base = { id: scan.id, name: scan.name, contentType: scan.contentType, status: scan.status, problem: scan.problem, transactionId: scan.transactionId };
  if (!read || scan.status === "ENTERED") return { ...base, read: null, prefill: null, checks: [] as ScanCheck[], newSupplier: null };

  const [ledgers, regs, items] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, isActive: true, type: "LIABILITY", OR: [{ partyType: "CREDITOR" }, { subtype: "PAYABLE" }] }, orderBy: { name: "asc" }, select: { id: true, name: true, gstin: true, pan: true, state: true, address: true } }),
    listRegistrations(workspaceId),
    prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, select: { id: true, name: true, sku: true, barcode: true, unit: true, altUnit: true, hsnCode: true, batchWise: true, serialNumbers: true } }),
  ]);
  const checks: ScanCheck[] = [];
  const warn = (text: string, href?: string) => checks.push({ tone: "warning", text, href });
  const info = (text: string) => checks.push({ tone: "info", text });
  const currency = ctx.workspace.defaultCurrency;
  const money = (v: string) => formatMoney(v, currency, { decimals: true });

  if (read.kind === "CREDIT_NOTE") warn("This looks like a credit or debit note, not a bill. Enter it under Credit and debit notes instead.");
  if (read.kind === "ORDER_OR_QUOTE") warn("This looks like an order, quotation or challan, not a bill.");
  if (read.kind === "OTHER") warn("This doesn't look like a supplier's bill.");

  // ── Who it is from ──
  const match = matchSupplier(read, ledgers);
  const party = match ? ledgers.find((l) => l.id === match.ledger.id)! : null;
  const gstin = validGstin(read.supplierGstin) ? read.supplierGstin : "";
  if (read.supplierGstin && !gstin) warn(`The supplier's GSTIN was read as ${read.supplierGstin}, which isn't valid. Check it on the bill.`);
  if (match?.by === "PAN" && party!.gstin && gstin) info(`${party!.name} has the same PAN but another GSTIN (${party!.gstin}). The one on this bill is used.`);
  if (match?.by === "NAME") info(`${party!.name} was found by name only.${gstin && !party!.gstin ? " Its ledger has no GSTIN yet." : ""}`);

  // ── What it was booked to before, and what the supplier's wording meant ──
  const [last, earlier, refs] = party
    ? await Promise.all([
        prisma.transaction.findFirst({ where: { workspaceId, partyLedgerId: party.id, voucherType: "PURCHASE", status: { notIn: ["REJECTED", "REVERSED"] } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], select: { invoiceLines: { select: { accountId: true, taxableValue: true, account: { select: { isActive: true, type: true, subtype: true } } } } } }),
        prisma.billScan.findMany({ where: { workspaceId, status: "ENTERED", transaction: { partyLedgerId: party.id } }, orderBy: { readAt: "desc" }, take: 60, select: { reading: true } }),
        prisma.billAllocation.findMany({ where: { workspaceId, accountId: party.id, type: "NEW_REF" }, select: { refNo: true, transactionId: true } }),
      ])
    : [null, [], []];
  const learned: Record<string, string> = {};
  for (const e of earlier) for (const [k, v] of Object.entries(stored(e.reading).learned ?? {})) learned[k] ??= v;
  const booked = new Map<string, number>();
  for (const l of last?.invoiceLines ?? []) if (l.account.isActive && (l.account.type === "EXPENSE" || l.account.subtype === "FIXED_ASSET")) booked.set(l.accountId, (booked.get(l.accountId) ?? 0) + Number(l.taxableValue));
  const account = [...booked].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const twin = read.billNumber ? refs.find((r) => sameNumber(r.refNo, read.billNumber)) : undefined;
  if (twin) warn(`${party!.name} already has a bill numbered ${twin.refNo}. This may be the same one.`, twin.transactionId ? `/w/${workspaceId}/transactions/${twin.transactionId}` : undefined);

  // ── Lines ──
  const matched = read.lines.map((l) => matchItem(l.description, items, learned));
  const { lines, notes } = formLines(read, (i) => Boolean(matched[i]));
  const start: ScanLine[] = lines.map((l) => {
    const item = l.from >= 0 ? matched[l.from] : null;
    const unit = unitOf(l.unit) ?? "";
    if (!item) return { ...l, unit: unit || "NOS", stockItem: "", batch: "", expiry: "" };
    const fits = unit === item.unit || (item.altUnit && unit === item.altUnit);
    if (unit && !fits) warn(`${item.name} is kept in ${item.unit}, but the bill says ${unit}. Check its quantity and rate.`);
    if (item.serialNumbers) info(`Enter the serial numbers of ${item.name}.`);
    return { ...l, name: item.name, hsn: l.hsn || item.hsnCode || "", unit: fits ? unit : item.unit, stockItem: item.id, batch: item.batchWise ? l.batch : "", expiry: item.batchWise ? l.expiry : "" };
  });
  notes.forEach(info);
  if (start.some((l) => !l.gstRate)) warn("Some GST rates couldn't be read. Fill them in.");

  // ── GST ──
  const taxed = chargesGst(read);
  const rcm = read.reverseCharge === "YES";
  const ours = regs.find((r) => r.gstin === read.buyerGstin);
  const registration = ours?.id ?? (regs.length === 1 ? regs[0].id : "");
  const ourState = regs.find((r) => r.id === registration)?.gstin.slice(0, 2) ?? "";
  const theirState = gstin ? gstin.slice(0, 2) : read.supplierState || party?.state || "";
  const place = registration ? read.placeOfSupply || ourState : read.placeOfSupply;
  const printedMode: GstMode = Number(read.igst || 0) > 0 ? "interstate" : taxed || rcm ? "local" : "none";
  const expected = registration ? gstModeFor(gstin ? theirState : party?.state, place) : null;
  if (taxed && expected && printedMode !== expected) {
    warn(expected === "local" ? `The bill charges IGST, but the supplier and the place of supply are both in ${states[place]}. Check the place of supply.` : `The bill charges CGST and SGST, but the supplier is in ${states[theirState] ?? "one state"} and the place of supply is ${states[place] ?? "another"}. Check the place of supply.`);
  }
  if (taxed && regs.length) {
    if (read.buyerGstin && !ours) warn(`The bill is made out to GSTIN ${read.buyerGstin}, which isn't one of yours. Its GST can't be claimed until the supplier corrects it.`);
    if (!read.buyerGstin) warn("Your GSTIN wasn't found on the bill. GST can be claimed only from a bill that shows it.");
  }
  if (Number(read.cess || 0) > 0) warn(`The bill has cess of ${money(read.cess)}. The form has no field for cess: add it as a line at 0% GST, or enter the bill as a journal.`);

  // ── Dates and total ──
  if (!read.billNumber) warn("The bill number couldn't be read.");
  if (!read.billDate) warn("The bill date couldn't be read, so today's is filled in.");
  else if (read.billDate > today) warn(`The bill date was read as ${formatDate(read.billDate)}, which is in the future.`);
  else if (read.billDate < `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`) warn(`The bill date was read as ${formatDate(read.billDate)}, more than a year ago.`);
  if (read.currency && read.currency !== currency) warn(`The bill is in ${read.currency}. Choose the currency and its rate below.`);
  const { roundOff, difference } = compareTotal(read, start, expected ?? printedMode);
  if (difference) warn(`The lines come to ${money(difference.replace("-", ""))} ${difference.startsWith("-") ? "more" : "less"} than the bill's total of ${money(read.total)}. Something was misread, or the bill has a charge that isn't in its lines.`);
  if (!read.total) warn("The bill's total couldn't be read, so it can't be compared.");
  read.unclear.forEach((u) => info(`Hard to read: ${u}`));

  const date = read.billDate && read.billDate <= today ? read.billDate : today;
  const prefill: ScanPrefill = {
    id: scan.id, party: party?.id ?? "", partyGstin: gstin, partyAddress: read.supplierAddress, place, registration, gst: expected ?? printedMode,
    reference: read.billNumber, date, due: read.dueDate && read.dueDate >= date ? read.dueDate : "", account, roundOff, rcm, lines: start, printedTotal: read.total,
  };

  let newSupplier: NewSupplier | null = null;
  if (!party && read.supplierName.length >= 2) {
    const accounts = await prisma.account.findMany({ where: { workspaceId }, select: { code: true, name: true } });
    const names = new Set(accounts.map((a) => a.name.toLowerCase()));
    // A ledger with the same name but another PAN (or not a supplier) keeps its name.
    const state = gstin ? gstin.slice(0, 2) : read.supplierState;
    const name = names.has(read.supplierName.toLowerCase()) ? `${read.supplierName.slice(0, 100)} (${gstin || "supplier"})` : read.supplierName;
    newSupplier = { code: codeFor(read.supplierName, new Set(accounts.map((a) => a.code.toUpperCase()))), name, gstin, pan: gstin ? gstin.slice(2, 12) : read.supplierPan, state, address: read.supplierAddress, phone: read.supplierPhone, email: read.supplierEmail };
  }
  return { ...base, read, prefill, checks, newSupplier };
}
export type OpenedScan = NonNullable<Awaited<ReturnType<typeof openScan>>>;

// ───────────────────────────── Saving ─────────────────────────────

/** Saves the bill, attaches the file to its voucher and takes it off the tray, all or nothing. `texts`: each line's wording on the bill. */
export async function saveScannedBill(ctx: ServiceCtx, raw: z.input<typeof billingInput>, scanId: string, texts: string[]) {
  return prisma.$transaction(async (tx) => {
    const saved = await saveBillIn(tx, ctx, raw);
    if (saved.voucherType !== "PURCHASE") throw badRequest("Choose a supplier: this form is for bills you received.");
    await enterScan(tx, ctx, scanId, saved.id, raw.items.map((i, n) => ({ text: texts[n] ?? "", stockItem: i.stockItem })));
    return saved;
  }, { maxWait: 10_000, timeout: 30_000 });
}

async function enterScan(tx: Tx, ctx: ServiceCtx, id: string, transactionId: string, lines: { text: string; stockItem?: string }[]) {
  const workspaceId = ctx.workspace.id;
  await tx.$queryRaw`SELECT id FROM bill_scans WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const scan = await tx.billScan.findFirst({ where: { id, workspaceId, ...mine(ctx) } });
  if (!scan) throw notFound("This bill was taken off the list. Reload the page.");
  // The same form sent twice.
  if (scan.transactionId === transactionId) return;
  if (scan.status === "ENTERED" || !scan.data) throw conflict("Someone has already entered this bill.");
  const learned = Object.fromEntries(lines.filter((l) => l.text && l.stockItem).map((l) => [plainText(l.text), l.stockItem!]));
  const doc = await tx.transactionDocument.create({ data: { transactionId, name: scan.name, digest: scan.digest, data: scan.data }, select: { id: true } });
  await tx.billScan.update({ where: { id }, data: { status: "ENTERED", transactionId, data: null, problem: null, reading: { ...stored(scan.reading), learned } satisfies Stored as unknown as Prisma.InputJsonValue } });
  await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TRANSACTION_DOCUMENT", entityId: doc.id, transactionId, action: "DOCUMENT_ATTACHED", after: { name: scan.name, digest: scan.digest }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
}
