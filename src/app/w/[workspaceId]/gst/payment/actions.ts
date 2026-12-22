"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { badRequest } from "@/lib/errors";
import { cancelGstChallan, cancelReturn, fileReturn, recordGstChallan } from "@/lib/accounting/gst-payments";
import { HEADS, MINORS, periodLabel } from "@/lib/accounting/gst-setoff";

const read = (data: FormData) => (name: string) => String(data.get(name) ?? "").trim();
const zodMessage = async (run: () => Promise<string>) => {
  try {
    return await run();
  } catch (e) {
    if (e instanceof ZodError) throw badRequest(e.issues[0]?.message ?? "Check the form.");
    throw e;
  }
};
const heads = (get: (n: string) => string, prefix: string) => {
  const out = Object.fromEntries(HEADS.map((h) => [h, get(`${prefix}_${h}`)]));
  return Object.values(out).some(Boolean) ? out : undefined;
};

export async function recordChallanAction(ws: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const get = read(data);
  const result = await actionResult(() =>
    zodMessage(async () => {
      const amounts = Object.fromEntries(HEADS.map((h) => [h, Object.fromEntries(MINORS.map((m) => [m, get(`${h}_${m}`)]))]));
      const c = await recordGstChallan(ctx, { registration: get("registration"), cpin: get("cpin"), cin: get("cin"), date: get("date"), account: get("account"), amounts, requestId: get("requestId") });
      return `Challan ${c.cpin} recorded: the money is in the GST cash ledger.`;
    }),
  );
  if (result?.ok) revalidatePath(`/w/${ws}/gst/payment`);
  return result;
}

export async function cancelChallanAction(ws: string, id: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_REVERSE");
  const result = await actionResult(async () => {
    await cancelGstChallan(ctx, id, read(data)("reason"));
    return "Challan cancelled. Its entry is reversed.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst/payment`);
  return result;
}

export async function fileReturnAction(ws: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_POST");
  const get = read(data);
  const result = await actionResult(() =>
    zodMessage(async () => {
      if (get("confirmed") !== "on") throw badRequest("Tick the box to confirm the return was filed on the portal with these figures.");
      const saved = await fileReturn(ctx, {
        registration: get("registration"), period: get("period"), filedOn: get("filedOn"), arn: get("arn"),
        opening: heads(get, "opening"), exempt: get("exempt") || undefined, total: get("total") || undefined, nonBusiness: get("nonBusiness") === "1",
        rule42Year: get("rule42Year") === "skip" ? "skip" : undefined,
        turnover: get("turnover") || undefined, interest: heads(get, "interest"), fee: heads(get, "fee"),
        outputLedger: get("outputLedger") || undefined, inputLedger: get("inputLedger") || undefined, requestId: get("requestId"),
      });
      return `GSTR-3B for ${periodLabel(saved.period)} filed in the books.`;
    }),
  );
  if (result?.ok) revalidatePath(`/w/${ws}`, "layout");
  return result;
}

export async function cancelReturnAction(ws: string, id: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_REVERSE");
  const result = await actionResult(async () => {
    await cancelReturn(ctx, id, read(data)("reason"));
    return "Return cancelled. Its journals are reversed.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}`, "layout");
  return result;
}

/** Monthly GSTR-3B, or quarterly under QRMP (turnover up to ₹5 crore). */
export async function setReturnFrequency(ws: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const get = read(data);
  const result = await actionResult(async () => {
    const frequency = get("frequency");
    if (frequency !== "MONTHLY" && frequency !== "QUARTERLY") throw badRequest("Choose monthly or quarterly.");
    const reg = await prisma.gstRegistration.findFirst({ where: { id: get("registration"), workspaceId: ws } });
    if (!reg) throw badRequest("Choose one of your GST registrations.");
    if (reg.returnFrequency === frequency) return "Nothing changed.";
    await prisma.$transaction(async (tx) => {
      await tx.gstRegistration.update({ where: { id: reg.id }, data: { returnFrequency: frequency } });
      await audit(tx, { workspaceId: ws, actor: ctx.actor, entityType: "GST_REGISTRATION", entityId: reg.id, action: "RETURN_FREQUENCY_CHANGED", before: { returnFrequency: reg.returnFrequency }, after: { returnFrequency: frequency } });
    });
    return frequency === "QUARTERLY" ? `${reg.gstin} now files GSTR-3B quarterly (QRMP).` : `${reg.gstin} now files GSTR-3B monthly.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst/payment`);
  return result;
}
