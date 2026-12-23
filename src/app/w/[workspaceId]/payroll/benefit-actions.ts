"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatMoney } from "@/lib/money";
import { bookBonusProvision, bookGratuity, deleteBonus, payBonus, setBonus, settle, undoBonusPayment, undoSettlement, updateBonusLine } from "@/lib/accounting/benefits";
import { monthLabel, saveBenefitSettings } from "@/lib/accounting/payroll";
import { field, on, run } from "./helpers";

const plain = (data: FormData, name: string) => field(data, name).replace(/,/g, "");
const entry = (t: { status: string; number: number }) => (t.status === "POSTED" ? `Booked as entry ${t.number}.` : `Saved as entry ${t.number}, waiting for approval.`);
const REDONE = " The draft pay run was worked out again.";

export async function setBonusAction(ws: string, year: number, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await setBonus(ctx, year, field(data, "rate"));
    return "Worked out.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/bonus`);
  return result;
}

export async function bonusLineAction(ws: string, year: number, lineId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await updateBonusLine(ctx, lineId, { wages: plain(data, "wages"), worked: field(data, "worked"), paidEarlier: plain(data, "paidEarlier"), excluded: on(data, "excluded"), note: field(data, "note") });
    return `${r.name}: ${r.payable}.`;
  });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll/bonus?year=${year}`);
}

export async function provideBonusAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => entry(await bookBonusProvision(ctx, id, field(data, "date"))));
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/bonus`);
  return result;
}

export async function payBonusAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await payBonus(ctx, id, field(data, "how") === "NOW" ? { how: "NOW", date: field(data, "date"), accountId: field(data, "accountId") } : { how: "SALARY", month: field(data, "month") });
    return `${r.txn ? `${entry(r.txn)} It shows` : `${r.people} ${r.people === 1 ? "person gets" : "people get"} it`} with the ${monthLabel(r.month)} salaries.${r.redone ? REDONE : ""}`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/bonus`);
  return result;
}

export async function undoBonusAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await undoBonusPayment(ctx, id);
    return "Taken back. The bonus can be changed again.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/bonus`);
  return result;
}

export async function deleteBonusAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await deleteBonus(ctx, id);
    return "Deleted.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll/bonus`);
}

export async function bookGratuityAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => entry((await bookGratuity(ctx, field(data, "asOf"), field(data, "scope") === "VESTED" ? "VESTED" : "ALL")).txn));
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/gratuity`);
  return result;
}

export async function settleAction(ws: string, employeeId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await settle(ctx, {
      employeeId, lastDay: field(data, "lastDay"), reason: field(data, "reason"), month: field(data, "month"), gratuity: plain(data, "gratuity"), gratuityExempt: plain(data, "gratuityExempt"), leaveExempt: plain(data, "leaveExempt"),
      leave: Object.fromEntries([...data.entries()].filter(([k]) => k.startsWith("leave:")).map(([k, v]) => [k.slice(6), String(v).trim()])),
    });
    return `${r.name}: ${formatMoney(r.total, ctx.workspace.defaultCurrency, { decimals: true })} with the ${monthLabel(r.month)} salaries.`;
  });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll/gratuity#leavers`);
}

export async function undoSettlementAction(ws: string, employeeId: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => `${await undoSettlement(ctx, employeeId)} is back on the rolls.`);
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/gratuity`);
  return result;
}

export async function benefitSettingsAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await saveBenefitSettings(ctx, { bonusEligibility: plain(data, "bonusEligibility"), bonusCeiling: plain(data, "bonusCeiling"), bonusMinimumWage: plain(data, "bonusMinimumWage"), gratuityCeiling: plain(data, "gratuityCeiling"), leaveDivisor: Number(field(data, "leaveDivisor")) });
    return "Saved. They apply to bonus, gratuity and leave worked out from now on.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/settings`);
  return result;
}
