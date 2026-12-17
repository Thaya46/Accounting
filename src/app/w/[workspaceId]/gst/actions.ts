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

const read = (data: FormData) => (name: string) => String(data.get(name) ?? "").trim();

export async function addRegistration(ws: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const get = read(data);
  const result = await actionResult(async () => {
    const gstin = get("gstin").toUpperCase();
    const legalName = get("legalName");
    const constitution = get("constitution");
    if (!legalName || legalName.length > 160) throw badRequest("Enter the registered legal name, up to 160 characters.");
    if (!constitution || constitution.length > 120) throw badRequest("Enter the constitution of business, up to 120 characters.");
    if (!validGstin(gstin)) throw badRequest("That GSTIN isn't valid. Check all 15 characters against the registration certificate.");
    await prisma.$transaction(async (tx) => {
      const id = randomUUID();
      const count = await tx.$executeRaw`INSERT INTO gst_registrations(id,"workspaceId",gstin,"legalName",constitution)
        VALUES (${id},${ws},${gstin},${legalName},${constitution}) ON CONFLICT DO NOTHING`;
      if (!count) throw conflict("This GSTIN is already registered in the workspace.");
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_REGISTRATION", entityId: id, action: "CREATED", after: { gstin, legalName, constitution } });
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
        const [reg] = await tx.$queryRaw<{ gstin: string }[]>`SELECT gstin FROM gst_registrations WHERE id=${registration} AND "workspaceId"=${ws}`;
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
