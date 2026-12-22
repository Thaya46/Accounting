"use server";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { audit } from "@/lib/audit";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { badRequest } from "@/lib/errors";
import { states } from "@/lib/accounting/gst-india";
import { PREFIX_RE } from "@/lib/accounting/invoice-math";
import { TRADE, TRADE_PREFIX_FIELD, type TradeKind } from "@/lib/accounting/trade-kinds";

const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const LOGO_MAX_BYTES = 200 * 1024;

/** What printed invoices show about the business: address, bank details, terms, logo and numbering. */
export async function saveInvoiceProfile(workspaceId: string, _previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "SETTINGS_MANAGE");
  const result = await actionResult(async () => {
    const get = (name: string) => String(form.get(name) ?? "").trim();
    const text = (name: string, label: string, max: number) => {
      const value = get(name);
      if (value.length > max) throw badRequest(`Keep the ${label} under ${max} characters.`);
      return value || null;
    };
    const matching = (name: string, label: string, re: RegExp, upper = true) => {
      const value = upper ? get(name).toUpperCase() : get(name);
      if (value && !re.test(value)) throw badRequest(`Check the ${label}.`);
      return value || null;
    };

    const stateCode = get("stateCode") || null;
    if (stateCode && !Object.hasOwn(states, stateCode)) throw badRequest("Choose your state.");
    const prefix = (name: string, fallback: string, label: string) => {
      const value = get(name).toUpperCase() || fallback;
      if (!PREFIX_RE.test(value)) throw badRequest(`The ${label} prefix can be 1 to 5 capital letters, digits or hyphens, starting with a letter.`);
      return value;
    };
    const salesPrefix = prefix("salesPrefix", "INV", "invoice");
    const creditPrefix = prefix("creditPrefix", "CN", "credit note");
    const debitPrefix = prefix("debitPrefix", "DN", "debit note");
    const tradePrefixes = Object.fromEntries((Object.keys(TRADE_PREFIX_FIELD) as TradeKind[]).map((k) => [TRADE_PREFIX_FIELD[k], prefix(TRADE_PREFIX_FIELD[k], TRADE[k].prefix, TRADE[k].label.toLowerCase())])) as Record<(typeof TRADE_PREFIX_FIELD)[TradeKind], string>;
    if (new Set([salesPrefix, creditPrefix, debitPrefix]).size < 3) throw badRequest("Use a different prefix for invoices, credit notes and debit notes.");
    if (new Set(Object.values(tradePrefixes)).size < 5) throw badRequest("Use a different prefix for each kind of quotation, order and note.");
    const data = {
      address: text("address", "address", 400),
      stateCode,
      phone: matching("phone", "phone number", /^[+\d][\d\s-]{5,19}$/, false),
      email: matching("email", "email address", /^[^\s@]+@[^\s@]+\.[^\s@]+$/, false),
      pan: matching("pan", "PAN (10 characters, like ABCDE1234F)", /^[A-Z]{5}\d{4}[A-Z]$/),
      tan: matching("tan", "TAN (10 characters, like CHEA12345B)", /^[A-Z]{4}\d{5}[A-Z]$/),
      bankName: text("bankName", "bank name", 120),
      bankAccount: matching("bankAccount", "bank account number", /^[A-Z0-9]{6,20}$/),
      bankIfsc: matching("bankIfsc", "IFSC (11 characters, like HDFC0001234)", /^[A-Z]{4}0[A-Z0-9]{6}$/),
      bankBranch: text("bankBranch", "branch", 120),
      upiId: matching("upiId", "UPI ID (like name@bank)", /^[\w.-]{2,256}@[A-Za-z]{2,64}$/, false),
      terms: text("terms", "terms", 1000),
      signatory: text("signatory", "signatory", 120),
      salesPrefix,
      creditPrefix,
      debitPrefix,
      ...tradePrefixes,
    };

    let logo: { logo: string | null } | Record<string, never> = {};
    const file = form.get("logo");
    if (get("removeLogo") === "on") logo = { logo: null };
    else if (file instanceof File && file.size > 0) {
      if (!LOGO_TYPES.includes(file.type)) throw badRequest("The logo must be a PNG, JPEG or WebP image.");
      if (file.size > LOGO_MAX_BYTES) throw badRequest("The logo must be smaller than 200 KB.");
      logo = { logo: `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}` };
    }

    await prisma.$transaction(async (tx) => {
      await tx.invoiceProfile.upsert({ where: { workspaceId }, create: { workspaceId, ...data, ...logo }, update: { ...data, ...logo } });
      await audit(tx, {
        workspaceId,
        actor: ctx.actor,
        entityType: "WORKSPACE",
        entityId: workspaceId,
        action: "INVOICE_DETAILS_UPDATED",
        after: { fields: Object.entries(data).filter(([, v]) => v).map(([k]) => k), logo: "logo" in logo ? (logo.logo ? "replaced" : "removed") : "unchanged" },
      });
    });
    return "Invoice details saved.";
  });
  if (result?.ok) revalidatePath(`/w/${workspaceId}/settings`);
  return result;
}
