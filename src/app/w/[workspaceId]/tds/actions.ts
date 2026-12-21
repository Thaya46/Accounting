"use server";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { recordChallan, saveSection } from "@/lib/accounting/tds";
import { isQuarter } from "@/lib/accounting/tds-rules";

const LABELS: Record<string, string> = {
  section: "section", entries: "entries to deposit", date: "deposit date", account: "bank account", bsr: "BSR code (7 digits)", serial: "challan serial number (5 digits)",
  interest: "interest", fee: "late fee", name: "name", oldSection: "old section", paymentCode: "payment code",
  rateIndividual: "rate for individuals", rateOther: "rate for others", rateNoPan: "rate without PAN", thresholdSingle: "limit for one bill", thresholdYear: "yearly limit",
};
function readable(e: unknown): unknown {
  if (e instanceof ZodError) return badRequest(`Please check the ${[...new Set(e.issues.map((i) => LABELS[String(i.path[0])] ?? "form"))].join(", ")}.`);
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}

export async function depositAction(workspaceId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = (name: string) => String(data.get(name) ?? "");
  const kind = field("kind") === "TCS" ? "TCS" : "TDS";
  const result = await actionResult(async () => {
    try {
      await recordChallan(ctx, {
        kind, section: field("section"), entries: data.getAll("entry").map(String), date: field("date"), account: field("account"),
        bsr: field("bsr"), serial: field("serial"), interest: field("interest"), fee: field("fee"), requestId: field("requestId"),
      });
    } catch (e) {
      throw readable(e);
    }
    return "Deposit recorded.";
  });
  if (!result?.ok) return result;
  const quarter = field("quarter");
  redirect(`/w/${workspaceId}/tds?kind=${kind}${isQuarter(quarter) ? `&q=${quarter}` : ""}`);
}

export async function saveSectionAction(workspaceId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const field = (name: string) => String(data.get(name) ?? "");
  const result = await actionResult(async () => {
    try {
      await saveSection(ctx, {
        id: field("id") || undefined, kind: field("kind") === "TCS" ? "TCS" : "TDS", name: field("name"), section: field("section"), oldSection: field("oldSection"),
        paymentCode: field("paymentCode").toUpperCase(), rateIndividual: field("rateIndividual"), rateOther: field("rateOther"), rateNoPan: field("rateNoPan"),
        thresholdSingle: field("thresholdSingle"), thresholdYear: field("thresholdYear"), onExcess: data.get("onExcess") === "on", isActive: data.get("isActive") === "on",
      });
    } catch (e) {
      throw readable(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${workspaceId}/tds/sections`);
}
