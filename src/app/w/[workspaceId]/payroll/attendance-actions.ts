"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { addHolidays, adjustLeave, recordLeave, removeAdjustment, removeHoliday, saveCalendar, saveLeaveType, saveMarks, saveOpenings, type marksInput } from "@/lib/accounting/attendance";
import { encashLeave, undoEncashment } from "@/lib/accounting/benefits";
import { monthLabel } from "@/lib/accounting/payroll";
import type { Accrual } from "@/lib/accounting/leave-rules";
import type { z } from "zod";
import { field, on, run } from "./helpers";

const nDays = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const REDONE = " The draft pay run was worked out again.";

export async function saveMarksAction(ws: string, changes: z.input<typeof marksInput>): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await saveMarks(ctx, changes);
    return `Saved ${nDays(r.changed)}.${r.redone ? REDONE : ""}`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance`);
  return result;
}

export async function recordLeaveAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await recordLeave(ctx, { employeeId: field(data, "employeeId"), what: field(data, "what"), from: field(data, "from"), to: field(data, "to"), half: on(data, "half"), countOffs: on(data, "countOffs"), note: field(data, "note") });
    return r.clearing ? `${r.name} is back at work on those days.` : `${r.name}: ${nDays(r.days)} ${r.what ? `of ${r.what}` : "absent"} recorded.${r.short !== null ? ` That is more than they have: the balance is now ${r.short}.` : ""}`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance`);
  return result;
}

export async function saveOpeningsAction(ws: string, employeeId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const values = Object.fromEntries([...data.entries()].filter(([k]) => k.startsWith("open:")).map(([k, v]) => [k.slice(5), String(v)]));
    return `Opening balances saved for ${await saveOpenings(ctx, employeeId, values)}.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/leave`);
  return result;
}

export async function adjustLeaveAction(ws: string, employeeId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await adjustLeave(ctx, employeeId, { leaveTypeId: field(data, "leaveTypeId"), days: field(data, "days").replace(/^\+/, ""), date: field(data, "date"), note: field(data, "note") });
    return `${r.name}'s ${r.type.toLowerCase()} changed.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/leave`);
  return result;
}

export async function removeAdjustmentAction(ws: string, entryId: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await removeAdjustment(ctx, entryId);
    return "Taken back.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/leave`);
  return result;
}

export async function encashAction(ws: string, employeeId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await encashLeave(ctx, { employeeId, leaveTypeId: field(data, "leaveTypeId"), days: field(data, "days"), date: field(data, "date"), month: field(data, "month") });
    return `${formatMoney(r.amount, ctx.workspace.defaultCurrency, { decimals: true })} goes to ${r.name} with the ${monthLabel(r.month)} salaries.${r.redone ? REDONE : ""}`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/leave`);
  return result;
}

export async function undoEncashmentAction(ws: string, extraId: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await undoEncashment(ctx, extraId);
    return "Taken back.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/leave`);
  return result;
}

export async function saveCalendarAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    await saveCalendar(ctx, { weeklyOffs: data.getAll("weeklyOffs").map(Number), altSaturdays: on(data, "altSaturdays"), leaveYearStart: Number(field(data, "leaveYearStart")), leaveFrom: field(data, "leaveFrom") });
    return "Saved. Leave balances now go by these days.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/setup`);
  return result;
}

export async function addHolidaysAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const n = await addHolidays(ctx, field(data, "holidays"));
    return `${n} ${n === 1 ? "holiday" : "holidays"} added.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/setup`);
  return result;
}

export async function removeHolidayAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => `${formatDate((await removeHoliday(ctx, id)).date.toISOString().slice(0, 10))} is a working day again.`);
  if (result?.ok) revalidatePath(`/w/${ws}/payroll/attendance/setup`);
  return result;
}

export async function saveLeaveTypeAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const accrual = field(data, "accrual") as Accrual;
    await saveLeaveType(ctx, {
      id: field(data, "id") || undefined, code: field(data, "code"), name: field(data, "name"), paid: field(data, "paid") === "yes", accrual, days: field(data, "days"),
      workedPer: Number(field(data, "workedPer") || 20), minWorked: Number(field(data, "minWorked") || 0), carryLimit: field(data, "carryLimit"), encashable: on(data, "encashable"), countOffs: on(data, "countOffs"), isActive: on(data, "isActive"),
    });
    return "Saved.";
  }, { code: "code (1 to 6 letters)", days: "days a year" });
  if (!result?.ok) return result;
  redirect(`/w/${ws}/payroll/attendance/setup`);
}
