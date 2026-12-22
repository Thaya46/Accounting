"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { states, validateB2bInvoice, validGstin } from "@/lib/accounting/gst-india";
import { invoiceRateRows, periodRange } from "@/lib/accounting/gst-register";
import { audit } from "@/lib/audit";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { dec } from "@/lib/money";
import { badRequest, conflict } from "@/lib/errors";
import { bookCmp08, CMP08_SPLIT_FROM, cmp08Ref, COMPOSITION_SCHEMES, isCompositionScheme, quarterLabel } from "@/lib/accounting/composition";
import { todayInTimeZone } from "@/lib/dates";
import { cancelGstr1Filing, markGstr1Filed } from "@/lib/accounting/gstr1-filing";
import { gstr9cPeriod, readGstr9cEntries, type Gstr9cEntries } from "@/lib/accounting/gstr9c";

/** REGULAR, or a composition scheme with its rate (the scheme's own unless another is given). */
function readScheme(get: (name: string) => string) {
  const scheme = get("scheme") || "REGULAR";
  if (scheme === "REGULAR") return { scheme, compositionRate: null };
  if (!isCompositionScheme(scheme)) throw badRequest("Choose regular or one of the composition schemes.");
  const rate = get("compositionRate") || COMPOSITION_SCHEMES[scheme].rate;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(rate) || !dec(rate).gt(0)) throw badRequest("Enter the composition rate as a percentage, such as 1 or 6.");
  return { scheme, compositionRate: rate };
}

const read = (data: FormData) => (name: string) => String(data.get(name) ?? "").trim();

export async function addRegistration(ws: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const get = read(data);
  const result = await actionResult(async () => {
    const gstin = get("gstin").toUpperCase();
    const legalName = get("legalName");
    const constitution = get("constitution");
    const { scheme, compositionRate } = readScheme(get);
    if (!legalName || legalName.length > 160) throw badRequest("Enter the registered legal name, up to 160 characters.");
    if (!constitution || constitution.length > 120) throw badRequest("Enter the constitution of business, up to 120 characters.");
    if (!validGstin(gstin)) throw badRequest("That GSTIN isn't valid. Check all 15 characters against the registration certificate.");
    await prisma.$transaction(async (tx) => {
      const id = randomUUID();
      const count = await tx.$executeRaw`INSERT INTO gst_registrations(id,"workspaceId",gstin,"legalName",constitution,scheme,"compositionRate")
        VALUES (${id},${ws},${gstin},${legalName},${constitution},${scheme},${compositionRate}::numeric) ON CONFLICT DO NOTHING`;
      if (!count) throw conflict("This GSTIN is already registered in the workspace.");
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_REGISTRATION", entityId: id, action: "CREATED", after: { gstin, legalName, constitution, scheme, compositionRate } });
    });
    return `${gstin} added for ${legalName}.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}

export async function classifyInvoice(ws: string, month: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const get = read(data);
  const result = await actionResult(async () => {
    if (get("confirmed") !== "on") throw badRequest("Tick the box to confirm this is a regular domestic sale.");
    const { start, end } = periodRange(month);
    const recipient = get("recipient").toUpperCase();
    const b2c = !recipient;
    const name = get("name");
    const place = get("place");
    if (!b2c && (!name || name.length > 160)) throw badRequest("Enter the customer's legal name, up to 160 characters.");
    if (!b2c && !validGstin(recipient)) throw badRequest("The customer's GSTIN isn't valid. Check all 15 characters, or leave it blank for an unregistered customer.");
    let number = "";
    try {
      await prisma.$transaction(async (tx) => {
        const registration = get("registration");
        const [reg] = await tx.$queryRaw<{ gstin: string; scheme: string }[]>`SELECT gstin,scheme FROM gst_registrations WHERE id=${registration} AND "workspaceId"=${ws}`;
        if (reg && reg.scheme !== "REGULAR") throw badRequest(`${reg.gstin} is under the composition scheme: it files CMP-08, not GSTR-1.`);
        const t = await tx.transaction.findFirst({ where: { id: get("invoice"), workspaceId: ws, status: "POSTED", voucherType: "SALES", currency: "INR", invoiceDate: { gte: start, lt: end } } });
        if (!reg || !t?.invoiceDate || !t.invoiceNumber || (!b2c && !t.taxableAmount)) throw badRequest(b2c ? "Choose a posted INR sales invoice from Invoices and bills." : "Choose a posted INR sales invoice that had GST entered in Invoices and bills.");
        number = t.invoiceNumber;
        // The likeliest slip: IGST is for another state, CGST + SGST for the registration's own state.
        const home = reg.gstin.slice(0, 2);
        if (!Object.hasOwn(states, place)) throw badRequest("Choose the place of supply.");
        if (dec(t.igstAmount).gt(0) && place === home) throw badRequest(`Invoice ${number} charged IGST, so the place of supply must be outside ${states[home]}.`);
        if (dec(t.cgstAmount).plus(dec(t.sgstAmount)).gt(0) && place !== home) throw badRequest(`Invoice ${number} charged CGST and SGST, so the place of supply must be ${states[home]}, the state of your registration.`);
        if (b2c) {
          await tx.gstB2bInvoice.deleteMany({ where: { transactionId: t.id, workspaceId: ws } });
        } else {
          try {
            const rows = await invoiceRateRows(tx, t.id);
            validateB2bInvoice(rows.map((r) => ({ supplier: reg.gstin, recipient, name, number, date: t.invoiceDate!, place, gross: t.amount.toString(), ...r })));
          } catch (e) {
            throw badRequest(e instanceof Error ? e.message : "Check the invoice details.");
          }
          const fy = t.invoiceDate.getUTCFullYear() - (t.invoiceDate.getUTCMonth() < 3 ? 1 : 0);
          await tx.$executeRaw`INSERT INTO gst_b2b_invoices("transactionId","workspaceId","registrationId","recipientGstin","recipientName","placeOfSupply","invoiceNumber","financialYear")
            VALUES(${t.id},${ws},${registration},${recipient},${name},${place},${number},${fy})
            ON CONFLICT ("transactionId") DO UPDATE SET "registrationId"=EXCLUDED."registrationId","recipientGstin"=EXCLUDED."recipientGstin","recipientName"=EXCLUDED."recipientName","placeOfSupply"=EXCLUDED."placeOfSupply"`;
        }
        // The invoice itself now says which GSTIN it was under and who it was for, so every GSTR-1 table agrees.
        await tx.transaction.update({
          where: { id: t.id },
          data: { gstRegistrationId: registration, placeOfSupply: place, partyGstin: b2c ? null : recipient, ...(b2c ? {} : { partyName: name }) },
        });
        await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_INVOICE", entityId: t.id, transactionId: t.id, action: b2c ? "B2C_CLASSIFIED" : "B2B_CLASSIFIED", after: { supplier: reg.gstin, recipient: b2c ? null : recipient, name: b2c ? null : name, place } });
      });
    } catch (e) {
      // 23505: the unique (registration, financial year, invoice number) rule.
      if (e instanceof Error && e.message.includes("23505")) throw conflict(`Invoice number ${number} is already used under this registration in the same financial year.`);
      throw e;
    }
    return b2c ? `Invoice ${number} reviewed as a sale to an unregistered customer.` : `Invoice ${number} reviewed. It is now included in the B2B file.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}

/** Moves a registration into or out of the composition scheme (usually from the start of a financial year). */
export async function setRegistrationScheme(ws: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const get = read(data);
  const result = await actionResult(async () => {
    const { scheme, compositionRate } = readScheme(get);
    const reg = await prisma.gstRegistration.findFirst({ where: { id: get("registration"), workspaceId: ws } });
    if (!reg) throw badRequest("Choose one of your GST registrations.");
    if (reg.scheme === scheme && (reg.compositionRate?.toString() ?? null) === (compositionRate === null ? null : dec(compositionRate).toFixed(2))) return "Nothing changed.";
    await prisma.$transaction(async (tx) => {
      await tx.gstRegistration.update({ where: { id: reg.id }, data: { scheme, compositionRate } });
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_REGISTRATION", entityId: reg.id, action: "SCHEME_CHANGED", before: { scheme: reg.scheme, compositionRate: reg.compositionRate?.toString() ?? null }, after: { scheme, compositionRate } });
    });
    return scheme === "REGULAR" ? `${reg.gstin} is now a regular registration.` : `${reg.gstin} is now under the composition scheme (${COMPOSITION_SCHEMES[scheme as keyof typeof COMPOSITION_SCHEMES].label}, ${Number(compositionRate)}%).`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}

/** Books a quarter's composition tax from the CMP-08 working. */
export async function bookCmp08Action(ws: string, registration: string, quarter: string, _previous: ActionResult, _data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    const txn = await bookCmp08(ctx, registration, quarter, todayInTimeZone(ctx.workspace.timeZone));
    return `Composition tax for ${quarterLabel(quarter)} booked as entry #${txn.number}${txn.status === "POSTED" ? "" : ", waiting for approval"}.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}

/** Marks a month's GSTR-1 as filed, keeping what it reported. */
export async function markGstr1FiledAction(ws: string, registration: string, month: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const get = read(data);
  const result = await actionResult(async () => {
    await markGstr1Filed(ctx, { registration, month, filedOn: get("filedOn"), arn: get("arn"), requestId: get("requestId") || randomUUID() });
    return "GSTR-1 marked as filed. Changes to its invoices from now on are reported as amendments in the next GSTR-1.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}

/** Cancels the latest GSTR-1 marked as filed. */
export async function cancelGstr1FilingAction(ws: string, id: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const result = await actionResult(async () => {
    await cancelGstr1Filing(ctx, id, read(data)("reason"));
    return "Filing cancelled. Mark it again once it's right.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}

/** Saves the GSTR-9C figures entered for a year (adjustments, audited figures and reasons). */
export async function saveGstr9cAction(ws: string, registration: string, fy: number, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const result = await actionResult(async () => {
    const reg = await prisma.gstRegistration.findFirst({ where: { id: registration, workspaceId: ws }, select: { id: true, gstin: true } });
    if (!reg) throw badRequest("Choose one of your GST registrations.");
    let entries: Gstr9cEntries;
    try {
      entries = readGstr9cEntries(read(data));
    } catch (e) {
      throw badRequest(e instanceof Error ? e.message : "Check the figures.");
    }
    const period = gstr9cPeriod(fy);
    const key = { workspaceId_registrationId_form_period: { workspaceId: ws, registrationId: reg.id, form: "GSTR9C", period } };
    await prisma.$transaction(async (tx) => {
      const before = await tx.gstStatementInput.findUnique({ where: key });
      await tx.gstStatementInput.upsert({
        where: key,
        create: { workspaceId: ws, registrationId: reg.id, form: "GSTR9C", period, entries, updatedById: ctx.actor.id, updatedByName: ctx.actor.name },
        update: { entries, updatedById: ctx.actor.id, updatedByName: ctx.actor.name },
      });
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_RETURN", entityId: `${reg.id}:GSTR9C:${period}`, action: "GSTR9C_SAVED", before: (before?.entries ?? null) as object | null, after: { gstin: reg.gstin, year: period, ...entries } });
    });
    return "GSTR-9C figures saved.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst/annual`);
  return result;
}

/** CMP-08 row 1(b): services supplied through an e-commerce operator who pays their tax under section 9(5). */
export async function saveCmp08EcoAction(ws: string, registration: string, quarter: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    const reg = await prisma.gstRegistration.findFirst({ where: { id: registration, workspaceId: ws }, select: { id: true, gstin: true, scheme: true } });
    if (!reg || !isCompositionScheme(reg.scheme)) throw badRequest("Choose a registration under the composition scheme.");
    if (!/^\d{4}-Q[1-4]$/.test(quarter) || quarter < CMP08_SPLIT_FROM) throw badRequest("Row 1(b) is on CMP-08 from October to December 2026.");
    if (await prisma.transaction.findFirst({ where: { workspaceId: ws, externalRef: cmp08Ref(reg.id, quarter), status: { in: ["POSTED", "PENDING_APPROVAL", "APPROVED", "DRAFT"] } }, select: { id: true } })) {
      throw conflict(`The composition tax for ${quarterLabel(quarter)} is booked: reverse it first to change this.`);
    }
    const eco = read(data)("eco").replace(/,/g, "") || "0";
    if (!/^\d{1,13}(\.\d{1,2})?$/.test(eco)) throw badRequest("Enter the value in rupees, like 25000.");
    const key = { workspaceId_registrationId_form_period: { workspaceId: ws, registrationId: reg.id, form: "CMP08", period: quarter } };
    await prisma.$transaction(async (tx) => {
      const before = await tx.gstStatementInput.findUnique({ where: key });
      await tx.gstStatementInput.upsert({
        where: key,
        create: { workspaceId: ws, registrationId: reg.id, form: "CMP08", period: quarter, entries: { eco }, updatedById: ctx.actor.id, updatedByName: ctx.actor.name },
        update: { entries: { eco }, updatedById: ctx.actor.id, updatedByName: ctx.actor.name },
      });
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_REGISTRATION", entityId: reg.id, action: "CMP08_ECO_SAVED", before: (before?.entries ?? null) as object | null, after: { gstin: reg.gstin, quarter, eco } });
    });
    return "Saved: the tax is worked out again without it.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}
