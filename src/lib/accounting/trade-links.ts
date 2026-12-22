/**
 * How documents follow one another: each line of an order, note, invoice or
 * bill can name the line it came from. Kept apart from trade-documents.ts so
 * billing can use it without importing the document service.
 */
import { Prisma } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { badRequest, conflict } from "@/lib/errors";
import { dec, Decimal } from "@/lib/money";
import { capsQuantity, TARGET_LABEL, TRADE, type TradeKind, type TradeTarget } from "./trade-kinds";

const fmtQty = (v: Decimal) => v.toDecimalPlaces(3).toString();

/** How much of each line later documents have taken: live documents and invoices only. */
/** Serial numbers already taken forward from each line (by invoices that still stand). */
export async function takenSerials(db: Tx, lineIds: string[]) {
  const taken = new Map<string, Set<string>>();
  if (!lineIds.length) return taken;
  const rows = await db.$queryRaw<{ id: string; serials: string[] }[]>`
    SELECT il."sourceLineId" AS id, il.serials FROM invoice_lines il JOIN transactions t ON t.id = il."transactionId"
     WHERE il."sourceLineId" = ANY(${lineIds}::text[]) AND t.status NOT IN ('REVERSED', 'REJECTED') AND cardinality(il.serials) > 0`;
  for (const r of rows) for (const s of r.serials) taken.set(r.id, (taken.get(r.id) ?? new Set()).add(s));
  return taken;
}

export async function takenQuantities(db: Tx, lineIds: string[]) {
  const taken = new Map<string, Decimal>();
  if (!lineIds.length) return taken;
  const rows = await db.$queryRaw<{ id: string; qty: Prisma.Decimal }[]>`
    SELECT x."sourceLineId" AS id, SUM(x.quantity) AS qty FROM (
      SELECT l."sourceLineId", l.quantity FROM trade_document_lines l JOIN trade_documents d ON d.id = l."documentId"
       WHERE l."sourceLineId" = ANY(${lineIds}::text[]) AND d.status <> 'CANCELLED'
      UNION ALL
      SELECT il."sourceLineId", il.quantity FROM invoice_lines il JOIN transactions t ON t.id = il."transactionId"
       WHERE il."sourceLineId" = ANY(${lineIds}::text[]) AND t.status NOT IN ('REVERSED', 'REJECTED')
    ) x GROUP BY x."sourceLineId"`;
  for (const r of rows) taken.set(r.id, dec(r.qty));
  return taken;
}

type Claim = { sourceLine?: string; qty: string; stockItemId: string | null; unit?: string };

/**
 * Checks that the lines a new document or invoice takes from earlier documents
 * still fit: same party, a document that can turn into this one, the same
 * stock item, and no more than is left. Locks those documents meanwhile.
 * Returns the source line of each claim (or null), and the kind of each.
 */
export async function claimSourceLines(tx: Tx, workspaceId: string, target: TradeTarget, partyId: string, claims: Claim[]) {
  const ids = [...new Set(claims.map((c) => c.sourceLine).filter((x): x is string => Boolean(x)))];
  if (!ids.length) return claims.map(() => null);
  const lines = await tx.tradeDocumentLine.findMany({ where: { id: { in: ids }, workspaceId }, include: { document: true } });
  if (lines.length !== ids.length) throw badRequest("A line refers to a document that isn't in this workspace. Start again from the document.");
  const docIds = [...new Set(lines.map((l) => l.documentId))];
  await tx.$queryRaw`SELECT id FROM trade_documents WHERE id = ANY(${docIds}::text[]) FOR UPDATE`;
  const fresh = new Map((await tx.tradeDocument.findMany({ where: { id: { in: docIds } } })).map((d) => [d.id, d]));
  const byId = new Map(lines.map((l) => [l.id, l]));
  for (const d of fresh.values()) {
    const kind = d.kind as TradeKind;
    if (d.status === "CANCELLED") throw conflict(`${TRADE[kind].label} ${d.number} was cancelled.`);
    if (d.status === "CLOSED") throw conflict(`${TRADE[kind].label} ${d.number} is closed. Reopen it first.`);
    if (!TRADE[kind].targets.includes(target)) throw badRequest(`A ${TARGET_LABEL[target]} can't be made from ${TRADE[kind].label.toLowerCase()} ${d.number}.`);
    if (d.partyId !== partyId) throw badRequest(`${TRADE[kind].label} ${d.number} is for ${d.partyName}. Choose the same customer or supplier.`);
  }
  const taken = await takenQuantities(tx, ids);
  const wanted = new Map<string, Decimal>();
  claims.forEach((c, n) => {
    if (!c.sourceLine) return;
    const src = byId.get(c.sourceLine)!;
    if ((src.stockItemId ?? null) !== (c.stockItemId ?? null)) throw badRequest(`Line ${n + 1}: keep the stock item from ${src.document.number}, or remove the line and add a new one.`);
    // Quantities left are counted in the source line's unit, so a line that follows it keeps that unit.
    if (src.stockItemId && c.unit && c.unit !== src.unit) throw badRequest(`Line ${n + 1}: ${src.document.number} has ${src.description} in ${src.unit}. Keep that unit.`);
    wanted.set(src.id, (wanted.get(src.id) ?? dec(0)).plus(c.qty));
  });
  for (const [id, qty] of wanted) {
    const src = byId.get(id)!;
    if (!capsQuantity(src.document.kind as TradeKind)) continue;
    const left = Decimal.max(dec(src.quantity).minus(taken.get(id) ?? 0), 0);
    if (qty.gt(left)) {
      const n = claims.findIndex((c) => c.sourceLine === id) + 1;
      throw conflict(left.isZero()
        ? `Line ${n}: nothing of ${src.description} is left on ${src.document.number}.`
        : `Line ${n}: only ${fmtQty(left)} ${src.unit} of ${src.description} ${left.eq(1) ? "is" : "are"} left on ${src.document.number}.`);
    }
  }
  return claims.map((c) => (c.sourceLine ? byId.get(c.sourceLine)! : null));
}

