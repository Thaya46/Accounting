import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, forbidden } from "@/lib/errors";
import { dec, money2 } from "@/lib/money";
import { isoDate, parseISODate } from "@/lib/dates";
import type { ServiceCtx } from "./transactions";
import { docKey, Gstr2bFileError, isImportSection, matchRows, parseGstr2b, rowTax, type BookDoc, type MatchResult, type RowForMatch } from "./gstr2b-match";

const MAX_BYTES = 4_000_000;

/** Reads a GSTR-2B JSON file and keeps its rows, replacing any earlier import for the same registration and month. */
export async function importGstr2b(ctx: ServiceCtx, input: { registrationId: string; fileName: string; text: string }) {
  if (!["DATA_IMPORT", "SETTINGS_MANAGE", "TRANSACTION_CREATE"].some((p) => ctx.permissions.has(p as never))) throw forbidden("Importing GSTR-2B needs permission to import data or create transactions.");
  const workspaceId = ctx.workspace.id;
  const registration = await prisma.gstRegistration.findFirst({ where: { id: input.registrationId, workspaceId } });
  if (!registration) throw badRequest("Choose one of your GST registrations.");
  if (input.text.length > MAX_BYTES) throw badRequest("This file is too large. Download one month's GSTR-2B at a time.");
  let json: unknown;
  try {
    json = JSON.parse(input.text.replace(/^\uFEFF/, ""));
  } catch {
    throw badRequest("This file isn't valid JSON. Upload the JSON file from the GST portal, not the Excel one.");
  }
  let parsed;
  try {
    parsed = parseGstr2b(json);
  } catch (e) {
    if (e instanceof Gstr2bFileError) throw badRequest(e.message);
    throw e;
  }
  if (parsed.gstin && parsed.gstin !== registration.gstin) throw badRequest(`This GSTR-2B is for ${parsed.gstin}, not ${registration.gstin}. Choose the matching registration.`);
  if (!parsed.period) throw badRequest("The file doesn't say which month it is for. Download it again from the GST portal.");
  const period = parsed.period;
  return prisma.$transaction(async (tx) => {
    const before = await tx.gstr2bImport.findUnique({ where: { workspaceId_registrationId_period: { workspaceId, registrationId: registration.id, period } }, include: { rows: { where: { linkedTransactionId: { not: null } } } } });
    // Keep hand-made matches when the same month is imported again.
    const links = new Map((before?.rows ?? []).map((r) => [`${r.section}|${r.supplierGstin}|${r.number}`, r.linkedTransactionId]));
    if (before) await tx.gstr2bImport.delete({ where: { id: before.id } });
    const created = await tx.gstr2bImport.create({
      data: {
        workspaceId, registrationId: registration.id, period, generatedOn: parsed.generatedOn, fileName: input.fileName.slice(0, 200) || "gstr2b.json", rowCount: parsed.rows.length,
        importedById: ctx.actor.id, importedByName: ctx.actor.name,
      },
    });
    if (parsed.rows.length) {
      await tx.gstr2bRow.createMany({
        data: parsed.rows.map((r) => ({
          ...r, importId: created.id, workspaceId, date: parseISODate(r.date),
          linkedTransactionId: links.get(`${r.section}|${r.supplierGstin}|${r.number}`) ?? null,
        })),
      });
    }
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GSTR2B", entityId: created.id, action: before ? "REIMPORTED" : "IMPORTED", after: { registration: registration.gstin, period, rows: parsed.rows.length }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return created;
  }, { timeout: 60000 });
}

type BookRow = { id: string; kind: "PURCHASE" | "DEBIT_NOTE"; gstin: string; name: string; number: string | null; date: Date; taxable: string; tax: string };

async function bookDocs(workspaceId: string, registrationId: string, from: Date, to: Date): Promise<BookDoc[]> {
  const rows = await prisma.$queryRaw<BookRow[]>`
    SELECT t.id, t."voucherType" AS kind, t."partyGstin" AS gstin, coalesce(t."partyName", a.name, t.description) AS name,
      coalesce(t."invoiceNumber", t.reference, t.number::text) AS number, coalesce(t."invoiceDate", t.date) AS date,
      coalesce(t."taxableAmount", t.amount)::text AS taxable,
      (coalesce(t."cgstAmount",0)+coalesce(t."sgstAmount",0)+coalesce(t."igstAmount",0))::text AS tax
    FROM transactions t LEFT JOIN accounts a ON a.id = t."partyLedgerId"
    WHERE t."workspaceId"=${workspaceId} AND t.status='POSTED' AND t."voucherType" IN ('PURCHASE','DEBIT_NOTE') AND t."partyGstin" IS NOT NULL
      AND (t."gstRegistrationId"=${registrationId} OR t."gstRegistrationId" IS NULL)
      AND coalesce(t."invoiceDate", t.date) >= ${from} AND coalesce(t."invoiceDate", t.date) <= ${to}
    ORDER BY coalesce(t."invoiceDate", t.date), t.number`;
  // Bills of entry: IGST paid at customs, listed in 2B under IMPG (or IMPGSEZ, with the SEZ unit's GSTIN). Matched by the entry's journal.
  const entries = await prisma.$queryRaw<{ id: string; gstin: string | null; number: string; date: Date; taxable: string; tax: string; port: string }[]>`
    SELECT b."transactionId" AS id, CASE WHEN b."fromSez" THEN b."supplierGstin" ELSE '' END AS gstin, b.number, b.date, b."portCode" AS port,
      (b."assessableValue"+b."basicDuty"+b."welfareSurcharge"+b."otherDuty")::text AS taxable, (b.igst+b.cess)::text AS tax
    FROM bills_of_entry b JOIN transactions t ON t.id=b."transactionId"
    WHERE b."workspaceId"=${workspaceId} AND b."registrationId"=${registrationId} AND t.status='POSTED' AND b.date >= ${from} AND b.date <= ${to}
    ORDER BY b.date`;
  return [
    ...rows.map((r) => ({ id: r.id, kind: r.kind, supplierGstin: r.gstin, supplierName: r.name, number: r.number ?? "", date: isoDate(r.date), taxable: money2(r.taxable), tax: money2(r.tax) })),
    ...entries.map((e) => ({ id: e.id, kind: "BILL_OF_ENTRY" as const, supplierGstin: e.gstin ?? "", supplierName: `Bill of entry · port ${e.port}`, number: e.number, date: isoDate(e.date), taxable: money2(e.taxable), tax: money2(e.tax) })),
  ];
}

const monthEnd = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0));

export type Gstr2bView = NonNullable<Awaited<ReturnType<typeof gstr2bView>>>;

/** One month's GSTR-2B against the books: what matches, what differs, what is missing on either side. */
export async function gstr2bView(workspaceId: string, registrationId: string, period: string) {
  const imported = await prisma.gstr2bImport.findUnique({ where: { workspaceId_registrationId_period: { workspaceId, registrationId, period } }, include: { rows: { orderBy: [{ supplierName: "asc" }, { date: "asc" }] } } });
  const end = monthEnd(period);
  const windowStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 18, 1));
  const year = end.getUTCMonth() + 1 >= 4 ? end.getUTCFullYear() : end.getUTCFullYear() - 1;
  const fyStart = new Date(Date.UTC(year, 3, 1));
  const books = await bookDocs(workspaceId, registrationId, windowStart, end);
  const rows: RowForMatch[] = (imported?.rows ?? []).map((r) => ({
    id: r.id, linkedTransactionId: r.linkedTransactionId, section: r.section as RowForMatch["section"], supplierGstin: r.supplierGstin, supplierName: r.supplierName, number: r.number,
    date: isoDate(r.date), noteType: r.noteType, value: money2(r.value), taxable: money2(r.taxable), igst: money2(r.igst), cgst: money2(r.cgst), sgst: money2(r.sgst), cess: money2(r.cess),
    placeOfSupply: r.placeOfSupply, reverseCharge: r.reverseCharge, itcAvailable: r.itcAvailable, reason: r.reason, supplierPeriod: r.supplierPeriod,
  }));
  const results = matchRows(rows, books);

  // A bill is accounted for once any month's 2B lists it (or it is linked to a 2B row).
  const everywhere = await prisma.gstr2bRow.findMany({ where: { workspaceId, import: { registrationId } }, select: { supplierGstin: true, number: true, linkedTransactionId: true, section: true } });
  const listedKeys = new Set(everywhere.filter((r) => !r.section.startsWith("CDN")).map((r) => `${r.supplierGstin}|${docKey(r.number)}`));
  const linked = new Set(everywhere.map((r) => r.linkedTransactionId).filter(Boolean));
  const matchedHere = new Set(results.map((r) => r.book?.id).filter(Boolean));
  const notIn2b = books.filter((b) => b.kind !== "DEBIT_NOTE" && b.date >= isoDate(fyStart) && dec(b.tax).gt(0) && !matchedHere.has(b.id) && !linked.has(b.id) && !listedKeys.has(`${b.supplierGstin}|${docKey(b.number)}`));

  const sum = (list: MatchResult[], filter: (r: MatchResult) => boolean) => money2(list.filter(filter).reduce((s, r) => s.plus(rowTax(r.row).times(r.row.noteType === "C" ? -1 : 1)), dec(0)));
  const count = (state: string) => results.filter((r) => r.state === state).length;
  return {
    imported: imported ? { id: imported.id, fileName: imported.fileName, generatedOn: imported.generatedOn, createdAt: imported.createdAt, by: imported.importedByName, rows: imported.rowCount } : null,
    results,
    notIn2b,
    // Bills of each supplier not matched to anything yet, for matching by hand.
    unmatchedBills: books.filter((b) => !matchedHere.has(b.id)),
    summary: {
      counts: { matched: count("matched"), differs: count("differs"), probable: count("probable"), missing: count("missing") },
      itcIn2b: sum(results, (r) => r.row.itcAvailable && !r.row.reverseCharge),
      itcMatched: sum(results, (r) => r.state === "matched" && r.row.itcAvailable && !r.row.reverseCharge),
      itcNotBooked: sum(results, (r) => r.state === "missing" && r.row.itcAvailable && !r.row.reverseCharge),
      itcWaiting: money2(notIn2b.reduce((s, b) => s.plus(b.tax), dec(0))),
      blocked: results.filter((r) => !r.row.itcAvailable).length,
    },
  };
}

/** Matches a 2B row to a bill by hand, or clears the match. */
export async function linkGstr2bRow(ctx: ServiceCtx, rowId: string, transactionId: string | null) {
  if (!["DATA_IMPORT", "SETTINGS_MANAGE", "TRANSACTION_CREATE"].some((p) => ctx.permissions.has(p as never))) throw forbidden("Matching GSTR-2B needs permission to import data or create transactions.");
  const workspaceId = ctx.workspace.id;
  const row = await prisma.gstr2bRow.findFirst({ where: { id: rowId, workspaceId } });
  if (!row) throw badRequest("That GSTR-2B row isn't in this workspace.");
  if (transactionId && isImportSection(row.section)) {
    const entry = await prisma.billOfEntry.findFirst({ where: { transactionId, workspaceId } });
    if (!entry) throw badRequest("Choose one of your bills of entry.");
  } else if (transactionId) {
    const t = await prisma.transaction.findFirst({ where: { id: transactionId, workspaceId, status: "POSTED", voucherType: { in: ["PURCHASE", "DEBIT_NOTE"] } } });
    if (!t) throw badRequest("Choose one of your posted supplier bills.");
    if (t.partyGstin && t.partyGstin !== row.supplierGstin) throw badRequest(`That bill is from ${t.partyGstin}, not ${row.supplierGstin}.`);
  }
  const updated = await prisma.gstr2bRow.update({ where: { id: row.id }, data: { linkedTransactionId: transactionId } });
  await audit(prisma, { workspaceId, actor: ctx.actor, entityType: "GSTR2B_ROW", entityId: row.id, action: transactionId ? "LINKED" : "UNLINKED", before: { linkedTransactionId: row.linkedTransactionId }, after: { linkedTransactionId: transactionId }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  return updated;
}
