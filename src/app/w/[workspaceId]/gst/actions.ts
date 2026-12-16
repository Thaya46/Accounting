"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { states, validateB2b, validGstin } from "@/lib/accounting/gst-india";
import { periodRange } from "@/lib/accounting/gst-register";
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
    if (get("confirmed") !== "on") throw badRequest("Tick the box to confirm this is a regular B2B sale.");
    const { start, end } = periodRange(month);
    const recipient = get("recipient").toUpperCase();
    const name = get("name");
    const place = get("place");
    if (!name || name.length > 160) throw badRequest("Enter the customer's legal name, up to 160 characters.");
    if (!validGstin(recipient)) throw badRequest("The customer's GSTIN isn't valid. Check all 15 characters.");
    let number = "";
    try {
      await prisma.$transaction(async (tx) => {
        const [reg] = await tx.$queryRaw<{ gstin: string }[]>`SELECT gstin FROM gst_registrations WHERE id=${get("registration")} AND "workspaceId"=${ws}`;
        const t = await tx.transaction.findFirst({ where: { id: get("invoice"), workspaceId: ws, status: "POSTED", voucherType: "SALES", currency: "INR", invoiceDate: { gte: start, lt: end } } });
        if (!reg || !t?.invoiceDate || !t.invoiceNumber || !t.taxableAmount || !t.gstRate) throw badRequest("Choose a posted INR sales invoice that had GST entered in Invoices and bills.");
        number = t.invoiceNumber;
        // The likeliest slip: IGST is for another state, CGST + SGST for the registration's own state.
        const home = reg.gstin.slice(0, 2);
        const interstate = dec(t.igstAmount).gt(0);
        if (!Object.hasOwn(states, place)) throw badRequest("Choose the place of supply.");
        if (interstate && place === home) throw badRequest(`Invoice ${number} charged IGST, so the place of supply must be outside ${states[home]}.`);
        if (!interstate && place !== home) throw badRequest(`Invoice ${number} charged CGST and SGST, so the place of supply must be ${states[home]}, the state of your registration.`);
        try {
          validateB2b({ supplier: reg.gstin, recipient, name, number, date: t.invoiceDate, place, taxable: t.taxableAmount.toString(), gross: t.amount.toString(), rate: t.gstRate.toString(), cgst: String(t.cgstAmount ?? 0), sgst: String(t.sgstAmount ?? 0), igst: String(t.igstAmount ?? 0) });
        } catch (e) {
          throw badRequest(e instanceof Error ? e.message : "Check the invoice details.");
        }
        const fy = t.invoiceDate.getUTCFullYear() - (t.invoiceDate.getUTCMonth() < 3 ? 1 : 0);
        await tx.$executeRaw`INSERT INTO gst_b2b_invoices("transactionId","workspaceId","registrationId","recipientGstin","recipientName","placeOfSupply","invoiceNumber","financialYear")
          VALUES(${t.id},${ws},${get("registration")},${recipient},${name},${place},${number},${fy})
          ON CONFLICT ("transactionId") DO UPDATE SET "registrationId"=EXCLUDED."registrationId","recipientGstin"=EXCLUDED."recipientGstin","recipientName"=EXCLUDED."recipientName","placeOfSupply"=EXCLUDED."placeOfSupply"`;
        await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_INVOICE", entityId: t.id, transactionId: t.id, action: "B2B_CLASSIFIED", after: { supplier: reg.gstin, recipient, name, place } });
      });
    } catch (e) {
      // 23505: the unique (registration, financial year, invoice number) rule.
      if (e instanceof Error && e.message.includes("23505")) throw conflict(`Invoice number ${number} is already used under this registration in the same financial year.`);
      throw e;
    }
    return `Invoice ${number} reviewed. It is now included in the download.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst`);
  return result;
}
