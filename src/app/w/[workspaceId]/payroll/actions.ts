"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import {
  deleteRun, postRun, recalculateRun, recordPayment, saveComponent, saveEmployee, saveSettings, startPayRun, updateLine, type PayHead,
} from "@/lib/accounting/payroll";
import { saveDeclaration, setSalaryChallan } from "@/lib/accounting/salary-tds";

const LABELS: Record<string, string> = {
  code: "employee code (letters, digits, / _ -)", name: "name", joinDate: "joining date", leaveDate: "leaving date", dateOfBirth: "date of birth", pan: "PAN (e.g. ABCDE1234F)",
  uan: "UAN (12 digits)", esiNumber: "ESI IP number (10 digits)", ifsc: "IFSC (e.g. HDFC0001234)", accountLast4: "last 4 digits of the account", salary: "salary amounts",
  ptRows: "professional tax slabs", pfCeiling: "PF wage ceiling", esiCeiling: "ESI wage ceiling", pfAdminRate: "PF admin charges %", edliRate: "EDLI %", esiEmployeeRate: "employee ESI %",
  esiEmployerRate: "employer ESI %", ptState: "state", rentPaid: "rent paid", landlordPan: "landlord's PAN", homeLoanInterest: "home loan interest", investments: "investments",
  npsOwn: "own NPS contribution", health: "health insurance", otherDeductions: "other deductions", otherIncome: "other income", previousSalary: "salary from the earlier employer",
  previousTds: "TDS by the earlier employer", regime: "tax regime", lop: "days without pay (whole or half days)", tds: "TDS", variable: "amounts", date: "date", amount: "amount", accountId: "bank account",
};
function readable(e: unknown): unknown {
  if (e instanceof ZodError) return badRequest(`Please check the ${[...new Set(e.issues.map((i) => LABELS[String(i.path[0])] ?? "form"))].join(", ")}.`);
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}
const run = (f: () => Promise<string>) => actionResult(async () => {
  try {
    return await f();
  } catch (e) {
    throw readable(e);
  }
});
const on = (data: FormData, name: string) => data.get(name) === "on";
const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

export async function startRunAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  let id = "";
  const result = await run(async () => {
    id = (await startPayRun(ctx, field(data, "month"))).id;
    return "Started.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll/${id}`);
}

export async function saveEmployeeAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const salary = [...data.entries()].filter(([k]) => k.startsWith("salary:")).map(([k, v]) => ({ componentId: k.slice(7), amount: String(v).replace(/,/g, "").trim() }));
    const e = await saveEmployee(ctx, {
      id: field(data, "id") || undefined, code: field(data, "code"), name: field(data, "name"), designation: field(data, "designation"), department: field(data, "department"),
      gender: field(data, "gender") as "" | "M" | "F" | "O", dateOfBirth: field(data, "dateOfBirth"), joinDate: field(data, "joinDate"), leaveDate: field(data, "leaveDate"),
      pan: field(data, "pan"), uan: field(data, "uan"), esiNumber: field(data, "esiNumber"), bankName: field(data, "bankName"), ifsc: field(data, "ifsc"), accountLast4: field(data, "accountLast4"),
      pf: on(data, "pf"), pfFullWages: on(data, "pfFullWages"), eps: on(data, "eps"), esi: on(data, "esi"), pt: on(data, "pt"), isActive: on(data, "isActive"), salary,
    });
    return `${e.name} saved.`;
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${ws}/payroll`);
  redirect(`/w/${ws}/payroll/employees`);
}

export async function saveSettingsAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ from: field(data, `pt-from-${i}`).replace(/,/g, ""), amount: field(data, `pt-amount-${i}`).replace(/,/g, ""), feb: field(data, `pt-feb-${i}`).replace(/,/g, ""), women: on(data, `pt-women-${i}`) })).filter((r) => r.from !== "" || r.amount !== "");
    await saveSettings(ctx, {
      ptState: field(data, "ptState"), ptPeriod: field(data, "ptPeriod") === "HALF_YEAR" ? "HALF_YEAR" : "MONTH", ptMonths: data.getAll("ptMonths").map(Number).filter(Boolean), ptRows: rows,
      pfCeiling: field(data, "pfCeiling").replace(/,/g, ""), wageRule50: on(data, "wageRule50"), pfAdminRate: field(data, "pfAdminRate"), edliRate: field(data, "edliRate"),
      esiCeiling: field(data, "esiCeiling").replace(/,/g, ""), esiEmployeeRate: field(data, "esiEmployeeRate"), esiEmployerRate: field(data, "esiEmployerRate"), pfCode: field(data, "pfCode"), esiCode: field(data, "esiCode"),
      tdsSignatory: field(data, "tdsSignatory"), tdsSignatoryFather: field(data, "tdsSignatoryFather"), tdsSignatoryRole: field(data, "tdsSignatoryRole"), citTds: field(data, "citTds"),
    });
    return "Payroll settings saved. They apply to pay runs worked out from now on.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/settings`);
  return result;
}

export async function saveComponentAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await saveComponent(ctx, {
      id: field(data, "id") || undefined, name: field(data, "name"), kind: field(data, "kind") === "DEDUCTION" ? "DEDUCTION" : "EARNING", isWage: on(data, "isWage"), prorate: on(data, "prorate"),
      variable: on(data, "variable"), taxHead: on(data, "hra") ? "HRA" : "", ledgerId: field(data, "ledgerId"), isActive: on(data, "isActive"),
    });
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll/settings`);
}

export async function updateLineAction(ws: string, runId: string, lineId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const variable = Object.fromEntries([...data.entries()].filter(([k]) => k.startsWith("var:")).map(([k, v]) => [k.slice(4), String(v).replace(/,/g, "").trim()]));
    const line = await updateLine(ctx, runId, lineId, { lop: field(data, "lop") || "0", tds: field(data, "tds").replace(/,/g, ""), variable });
    return `${line.name}: net pay ${line.net.toString()}.`;
  });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll/${runId}`);
}

export async function recalculateAction(ws: string, runId: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await recalculateRun(ctx, runId);
    const parts = [r.added ? `${r.added} added` : "", r.removed ? `${r.removed} no longer on the rolls removed` : ""].filter(Boolean);
    return `Worked out again with the latest salaries${parts.length ? ` (${parts.join(", ")})` : ""}.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/${runId}`);
  return result;
}

export async function deleteRunAction(ws: string, runId: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await deleteRun(ctx, runId);
    return "Deleted.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll`);
}

export async function postRunAction(ws: string, runId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const txn = await postRun(ctx, runId, { date: field(data, "date") });
    return txn.status === "POSTED" ? `Posted as entry ${txn.number} on ${formatDate(field(data, "date"))}.` : `Saved as entry ${txn.number}, waiting for approval.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/${runId}`);
  return result;
}

export async function paymentAction(ws: string, runId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const txn = await recordPayment(ctx, runId, { head: field(data, "head") as PayHead, accountId: field(data, "accountId"), date: field(data, "date"), amount: field(data, "amount").replace(/,/g, ""), reference: field(data, "reference"), bsr: field(data, "bsr"), serial: field(data, "serial") });
    return txn.status === "POSTED" ? `Recorded as entry ${txn.number}.` : `Saved as entry ${txn.number}, waiting for approval.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/${runId}`);
  return result;
}

export async function saveDeclarationAction(ws: string, employeeId: string, taxYear: number, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const m = (name: string) => field(data, name);
    await saveDeclaration(ctx, {
      employeeId, taxYear, regime: m("regime") === "OLD" ? "OLD" : "NEW", rentPaid: m("rentPaid"), metro: on(data, "metro"), landlordPan: m("landlordPan"),
      homeLoanInterest: m("homeLoanInterest"), lender: m("lender"), investments: m("investments"), npsOwn: m("npsOwn"), health: m("health"), otherDeductions: m("otherDeductions"),
      otherIncome: m("otherIncome"), previousSalary: m("previousSalary"), previousTds: m("previousTds"),
    });
    return "Saved. Pay runs worked out from now on use it for the TDS suggestion.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/tax`);
  return result;
}

export async function setSalaryChallanAction(ws: string, paymentId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await setSalaryChallan(ctx, paymentId, field(data, "bsr"), field(data, "serial"));
    return "Challan details saved.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/tds/salary`);
  return result;
}
