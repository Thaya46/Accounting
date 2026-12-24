import { ZodError } from "zod";
import { actionResult } from "@/lib/action-result";
import { badRequest } from "@/lib/errors";

const LABELS: Record<string, string> = {
  code: "employee code (letters, digits, / _ -)", name: "name", joinDate: "joining date", leaveDate: "leaving date", dateOfBirth: "date of birth", pan: "PAN (e.g. ABCDE1234F)",
  email: "email address", uan: "UAN (12 digits)", esiNumber: "ESI IP number (10 digits)", ifsc: "IFSC (e.g. HDFC0001234)", accountNumber: "account number (6 to 34 letters and digits)", number: "account number (6 to 34 letters and digits)", salary: "salary amounts",
  ptRows: "professional tax slabs", pfCeiling: "PF wage ceiling", esiCeiling: "ESI wage ceiling", pfAdminRate: "PF admin charges %", edliRate: "EDLI %", esiEmployeeRate: "employee ESI %",
  esiEmployerRate: "employer ESI %", ptState: "state", rentPaid: "rent paid", landlordPan: "landlord's PAN", homeLoanInterest: "home loan interest", investments: "investments",
  npsOwn: "own NPS contribution", health: "health insurance", otherDeductions: "other deductions", otherIncome: "other income", previousSalary: "salary from the earlier employer",
  previousTds: "TDS by the earlier employer", regime: "tax regime", lop: "days without pay (whole or half days)", tds: "TDS", variable: "amounts", date: "date", amount: "amount", accountId: "bank account",
  from: "first day", to: "last day", days: "days (whole or half)", workedPer: "days worked for each day of leave", minWorked: "days to work first", carryLimit: "days carried forward", note: "reason (a few words)",
  weeklyOffs: "weekly offs", leaveFrom: "day balances start", leaveYearStart: "leave year", leaveTypeId: "kind of leave", employeeId: "employee", month: "month", what: "kind of leave",
  bonusEligibility: "wage limit for the bonus", bonusCeiling: "wages the bonus is worked out on", bonusMinimumWage: "minimum wage", gratuityCeiling: "most gratuity payable", leaveDivisor: "days in a month (20 to 31)",
  wages: "wages", worked: "days worked", paidEarlier: "bonus paid earlier", lastDay: "last day", reason: "reason for leaving", gratuity: "gratuity", gratuityExempt: "tax-free gratuity", leaveExempt: "tax-free leave encashment", leave: "days of leave",
  payDate: "payment date", remarks: "remarks", layout: "file layout", employeeIds: "employees", columns: "columns", nameMax: "longest name", remarksMax: "longest remark", neft: "codes",
};
function readable(e: unknown, own: Record<string, string>): unknown {
  if (e instanceof ZodError) return badRequest(`Please check the ${[...new Set(e.issues.map((i) => own[String(i.path[0])] ?? LABELS[String(i.path[0])] ?? "form"))].join(", ")}.`);
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}
/** Runs a payroll form action, naming the fields that need correcting. */
export const run = (f: () => Promise<string>, labels: Record<string, string> = {}) => actionResult(async () => {
  try {
    return await f();
  } catch (e) {
    throw readable(e, labels);
  }
});
export const on = (data: FormData, name: string) => data.get(name) === "on";
export const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();
