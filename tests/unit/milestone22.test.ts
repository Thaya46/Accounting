import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { dayCount, daysBetween, describeAccrual, leaveBalance, leaveYear, offDay, workingDayCounter, type BalanceEntry, type DayMark, type LeaveRule, type WorkCalendar } from "@/lib/accounting/leave-rules";
import { bonusAmount, bonusDueBy, bonusWages, encashment, fullMonthWages, gratuityDueBy, gratuityFor, gratuityYears, leaveExemption, serviceLabel, serviceLength, wagesOf } from "@/lib/accounting/benefit-rules";
import { bankRows, bankText, BUILT_IN, cleanAccount, dateIn, layoutSpec, plainText, type BankFileInput } from "@/lib/accounting/bank-file";
import { computePay, DEFAULT_PT, type PayInput } from "@/lib/accounting/payroll-rules";
import { NO_DECLARATION, salaryWorking } from "@/lib/accounting/salary-tax";
import { parseHolidays } from "@/lib/accounting/attendance";

const sundays: WorkCalendar = { weeklyOffs: [0], altSaturdays: false, holidays: new Map([["2026-01-26", "Republic Day"]]) };

describe("working days", () => {
  it("knows weekly offs, holidays and the second and fourth Saturdays", () => {
    expect(offDay("2026-12-20", sundays)).toBe("WEEKLY");
    expect(offDay("2026-01-26", sundays)).toBe("HOLIDAY");
    expect(offDay("2026-12-23", sundays)).toBeNull();
    const alt = { ...sundays, altSaturdays: true };
    // December 2026: Saturdays fall on 5, 12, 19 and 26.
    expect(["05", "12", "19", "26"].map((d) => offDay(`2026-12-${d}`, alt))).toEqual([null, "WEEKLY", null, "WEEKLY"]);
  });
  it("counts working days between two days", () => {
    const n = workingDayCounter(sundays, "2026-01-01", "2026-12-31");
    expect(n("2026-01-01", "2026-01-31")).toBe(26); // 31 less 4 Sundays and Republic Day
    expect(n("2026-12-21", "2026-12-26")).toBe(6);
    expect(n("2026-12-26", "2026-12-21")).toBe(0);
    expect(dayCount("2026-02-01", "2026-02-28")).toBe(28);
    expect(daysBetween("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });
  it("starts the leave year in any month", () => {
    expect(leaveYear("2026-12-23", 1)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(leaveYear("2026-03-31", 4)).toEqual({ from: "2025-04-01", to: "2026-03-31" });
  });
});

describe("leave balances", () => {
  const plain: WorkCalendar = { weeklyOffs: [0], altSaturdays: false, holidays: new Map() };
  const working = workingDayCounter(plain, "2025-01-01", "2027-12-31");
  const EL: LeaveRule = { id: "EL", accrual: "WORKED", days: 0, workedPer: 20, minWorked: 180, carryLimit: 30 };
  const CL: LeaveRule = { id: "CL", accrual: "YEARLY", days: 12, workedPer: 20, minWorked: 0, carryLimit: 0 };
  const balance = (rule: LeaveRule, asOf: string, o: { join?: string; left?: string; from?: string; marks?: DayMark[]; entries?: BalanceEntry[] } = {}) =>
    leaveBalance({ rule, joinDate: o.join ?? "2020-01-01", leaveDate: o.left ?? null, from: o.from ?? "2026-01-01", asOf, yearStartMonth: 1, marks: o.marks ?? [], entries: o.entries ?? [], working });
  const days = (from: string, to: string, m: Partial<DayMark>): DayMark[] => daysBetween(from, to).map((date) => ({ date, leaveTypeId: null, leave: 0, absent: 0, paid: false, ...m }));
  const opening = (n: number): BalanceEntry => ({ date: "2026-01-01", kind: "OPENING", days: n });

  it("gives a day for every 20 worked, once 180 days are worked", () => {
    // January to June 2026: 181 days less 26 Sundays = 155 worked. 7 days are earned, but not usable yet.
    expect(balance(EL, "2026-06-30", { entries: [opening(10)] })).toMatchObject({ balance: 10, pending: 7 });
    // The whole year: 365 less 52 Sundays = 313, so 15 days.
    expect(balance(EL, "2026-12-31", { entries: [opening(10)] })).toMatchObject({ balance: 25, pending: 0 });
  });
  it("carries at most 30 days into the next year", () => {
    const b = balance(EL, "2027-01-31", { entries: [opening(25)] });
    expect(b.years[0]).toMatchObject({ opening: 25, credited: 15, lapsed: 10, closing: 30 });
    expect(b.balance).toBe(30);
    expect(balance(EL, "2026-12-30", { entries: [opening(25)] }).overLimit).toBe(10);
  });
  it("counts paid leave towards the 180 days, but not days without pay", () => {
    // 313 working days in the year; 134 of them away leaves 179.
    const away = daysBetween("2026-02-01", "2026-12-31").filter((d) => !offDay(d, plain)).slice(0, 134);
    const marks = (m: Partial<DayMark>) => away.map((date) => ({ date, leaveTypeId: null, leave: 0, absent: 0, paid: false, ...m }));
    expect(balance(EL, "2026-12-31", { marks: marks({ absent: 1 }) })).toMatchObject({ balance: 0, pending: 8 });
    expect(balance(EL, "2026-12-31", { marks: marks({ leave: 1, leaveTypeId: "ML", paid: true }) })).toMatchObject({ balance: 8, pending: 0 });
  });
  it("asks a joiner for a quarter of the days left in the year", () => {
    // Joined 1 October: 92 days are left, so 23 must be worked. By 23 October 20 are; by the 27th, 23.
    expect(balance(EL, "2026-10-23", { join: "2026-10-01" })).toMatchObject({ balance: 0, pending: 1 });
    expect(balance(EL, "2026-10-27", { join: "2026-10-01" })).toMatchObject({ balance: 1, pending: 0 });
  });
  it("pays someone leaving what they earned, however few days they worked, and stops there", () => {
    const b = balance(EL, "2026-12-31", { left: "2026-03-31" }); // 90 days less 13 Sundays = 77 worked
    expect([b.balance, b.pending]).toEqual([3, 0]);
    // Two years on nothing more is earned, and nothing lapses.
    expect(balance(EL, "2027-06-30", { left: "2026-03-31", entries: [opening(40)] }).balance).toBe(43);
  });
  it("gives yearly leave at the start, in proportion to joiners, and nothing carries over", () => {
    expect(balance(CL, "2026-01-01").balance).toBe(12);
    expect(balance(CL, "2026-10-31", { join: "2026-10-05" }).balance).toBe(3);
    const taken = days("2026-03-02", "2026-03-05", { leave: 1, leaveTypeId: "CL", paid: true });
    expect(balance(CL, "2026-12-31", { marks: taken }).balance).toBe(8);
    expect(balance(CL, "2027-01-01", { marks: taken })).toMatchObject({ balance: 12 });
    // Balances that begin during a year rely on the opening figure.
    expect(balance(CL, "2026-12-23", { from: "2026-12-01", entries: [opening(4)] }).balance).toBe(4);
  });
  it("adds a twelfth each month, and keeps leave booked ahead apart", () => {
    const monthly: LeaveRule = { ...CL, accrual: "MONTHLY", days: 18, carryLimit: null };
    const ahead = days("2026-05-04", "2026-05-05", { leave: 1, leaveTypeId: "CL", paid: true });
    expect(balance(monthly, "2026-04-30", { marks: ahead })).toMatchObject({ balance: 6, planned: 2 });
  });
  it("takes adjustments and leave paid out", () => {
    const entries: BalanceEntry[] = [opening(20), { date: "2026-02-10", kind: "ADJUST", days: 1.5 }, { date: "2026-02-20", kind: "ENCASHED", days: 5 }];
    expect(balance(EL, "2026-02-28", { entries }).balance).toBe(16.5);
    expect(balance(EL, "2026-02-15", { entries }).balance).toBe(21.5);
  });
  it("says what each kind gives", () => {
    expect(describeAccrual(EL)).toBe("1 day for every 20 days worked, after 180 days in the year; up to 30 days carry forward");
    expect(describeAccrual(CL)).toBe("12 days at the start of the year; nothing carries forward");
  });
  it("reads a pasted list of holidays", () => {
    expect(parseHolidays("26/01/2027 Republic Day\n2027-08-15, Independence Day\n2nd October 2027 - Gandhi Jayanti\n")).toEqual([
      { date: "2027-01-26", name: "Republic Day" }, { date: "2027-08-15", name: "Independence Day" }, { date: "2027-10-02", name: "Gandhi Jayanti" },
    ]);
    expect(() => parseHolidays("Diwali 8 Nov")).toThrow(/date first/);
    expect(() => parseHolidays("31/02/2027 Nothing")).toThrow(/date first/);
  });
});

describe("bonus", () => {
  const rules = { eligibility: "21000", ceiling: "7000", minimumWage: null };
  it("counts wages up to the ceiling, for the days paid, in the months within the limit", () => {
    const month = (wages: string, paidDays = "30") => ({ wages, days: 30, paidDays });
    expect(bonusWages(Array.from({ length: 12 }, () => month("8000")), rules)).toEqual({ earned: "96000.00", wages: "84000.00", monthsWithin: 12 });
    expect(bonusWages([month("6000"), month("9000", "15"), month("22000")], rules)).toEqual({ earned: "32500.00", wages: "9500.00", monthsWithin: 2 });
    // A higher minimum wage takes the place of the ceiling.
    expect(bonusWages([month("12000")], { ...rules, minimumWage: "10500" }).wages).toBe("10500.00");
  });
  it("is the rate on those wages, at least ₹100, due in eight months", () => {
    expect([bonusAmount("84000", "8.33"), bonusAmount("84000", "20"), bonusAmount("600", "8.33"), bonusAmount("0", "8.33")]).toEqual(["6997.00", "16800.00", "100.00", "0.00"]);
    expect([bonusDueBy("2026-03-31"), bonusDueBy("2025-12-31")]).toEqual(["2026-11-30", "2026-08-31"]);
  });
  it("finds the full month's wages behind part pay", () => {
    expect(fullMonthWages("6967.74", "27", 31, 1).toString()).toBe("8000");
    expect(fullMonthWages("8000", "31", 31, 1).toString()).toBe("8000");
    expect(fullMonthWages("0", "0", 31, 1).toString()).toBe("0");
    expect([wagesOf("8000", "24000", true).toString(), wagesOf("8000", "24000", false).toString()]).toEqual(["12000", "8000"]);
  });
});

describe("gratuity", () => {
  it("measures service to the day", () => {
    expect(serviceLength("2019-01-16", "2026-07-15")).toEqual({ years: 7, months: 6, days: 0 });
    expect(serviceLength("2020-01-31", "2020-02-29")).toEqual({ years: 0, months: 1, days: 1 });
    expect(serviceLength("2026-12-23", "2026-12-22")).toEqual({ years: 0, months: 0, days: 0 });
    expect([serviceLabel({ years: 7, months: 6, days: 3 }), serviceLabel({ years: 1, months: 0, days: 3 }), serviceLabel({ years: 0, months: 0, days: 1 })]).toEqual(["7 years 6 months", "1 year", "1 day"]);
  });
  it("counts more than six months as a year", () => {
    expect([gratuityYears({ years: 7, months: 6, days: 0 }), gratuityYears({ years: 7, months: 6, days: 1 }), gratuityYears({ years: 7, months: 11, days: 0 })]).toEqual([7, 8, 8]);
  });
  const g = (o: Partial<Parameters<typeof gratuityFor>[0]>) => gratuityFor({ joinDate: "2016-04-01", lastDay: "2026-03-31", wages: "26000", fixedTerm: false, covered: true, ceiling: "2000000", ...o });
  it("is 15 days' wages of 26 a year, up to the ceiling", () => {
    expect(g({})).toMatchObject({ years: 10, amount: "150000.00", due: true, capped: false });
    expect(g({ wages: "400000" })).toMatchObject({ worked: "2307692.00", amount: "2000000.00", capped: true });
  });
  it("needs five years, one on a fixed term, none on death", () => {
    const short = { joinDate: "2023-01-01", lastDay: "2026-03-31" };
    expect(g(short).due).toBe(false);
    expect(g({ ...short, fixedTerm: true }).due).toBe(true);
    expect(g({ ...short, reason: "DEATH" }).due).toBe(true);
    expect(g({ covered: false }).due).toBe(false);
    expect(gratuityDueBy("2026-12-20")).toBe("2027-01-19");
  });
  it("values unused leave, and what of it is free of tax on retirement", () => {
    expect(encashment("10", "26000", 26)).toBe("10000.00");
    // The least of ₹1,00,000 paid, ₹25 lakh, ten months (₹3,00,000) and 60 days' pay (₹60,000).
    expect(leaveExemption({ amount: "100000", basic: "30000", days: "60", completedYears: 5 })).toBe("60000.00");
    expect(leaveExemption({ amount: "50000", basic: "30000", days: "60", completedYears: 1 })).toBe("30000.00");
  });
});

describe("one-off pay in a pay run", () => {
  const input: PayInput = {
    days: 30, paidDays: "30", pf: true, pfFullWages: false, eps: true, esi: true, pt: true, gender: "M", monthNo: 11, tds: "0",
    settings: { pfCeiling: "25000", wageRule50: true, esiEmployeeRate: "0.75", esiEmployerRate: "3.25", ptTable: DEFAULT_PT["29"].table },
    components: [{ id: "b", name: "Basic", kind: "EARNING", isWage: true, prorate: true, amount: "10000" }, { id: "h", name: "HRA", kind: "EARNING", isWage: false, prorate: true, amount: "8000" }],
  };
  it("adds to the pay without touching PF, ESI or professional tax", () => {
    const before = computePay(input);
    const after = computePay({ ...input, oneOff: [{ id: "extra:BONUS", name: "Bonus", amount: "9000" }] });
    expect([after.pfEmployee, after.esiEmployee, after.pt, after.pfWages, after.esiWages]).toEqual([before.pfEmployee, before.esiEmployee, before.pt, before.pfWages, before.esiWages]);
    expect([after.gross, Number(after.net) - Number(before.net)]).toEqual(["27000.00", 9000]);
    expect(after.earnings.at(-1)).toEqual({ componentId: "extra:BONUS", name: "Bonus", amount: "9000.00" });
  });
  it("takes back what was paid ahead, and pays someone who worked no days", () => {
    const paid = computePay({ ...input, oneOff: [{ id: "x", name: "Bonus", amount: "9000" }], paidAhead: [{ id: "y", name: "Bonus paid", amount: "9000" }] });
    expect(paid.net).toBe(computePay(input).net);
    const gone = computePay({ ...input, paidDays: "0", oneOff: [{ id: "x", name: "Gratuity", amount: "55385" }] });
    expect([gone.gross, gone.pfEmployee, gone.esiEmployee, gone.pt, gone.net]).toEqual(["55385.00", "0.00", "0.00", "0.00", "55385.00"]);
  });
  it("leaves the tax-free part out of the year's income in either regime", () => {
    const pay = { gross: "2000000", exempt: "500000", hra: "0", wages: "0", pf: "0", pt: "0" };
    const w = salaryWorking(pay, NO_DECLARATION);
    expect([w.salary, w.otherExempt, w.netSalary]).toEqual(["2000000.00", "500000.00", "1500000.00"]);
    expect(salaryWorking(pay, { ...NO_DECLARATION, regime: "OLD" }).netSalary).toBe("1500000.00");
    expect(salaryWorking({ ...pay, exempt: undefined }, NO_DECLARATION).otherExempt).toBe("0.00");
  });
});

describe("bank payment files", () => {
  const input: BankFileInput = {
    debitAccount: "001234567890", debitIfsc: "ICIC0000011", date: "2026-12-31", remarks: "Salary December 2026",
    payments: [
      { code: "EMP-001", name: "Asha D'Souza", account: "000111222333", ifsc: "ICIC0000099", bank: "ICICI", amount: "38250" },
      { code: "EMP-002", name: "Bala, K.", account: "50100000000001", ifsc: "HDFC0000002", bank: "HDFC", amount: "250000.5" },
    ],
  };
  const spec = (key: string) => BUILT_IN.find((b) => b.key === key)!.spec;
  it("writes ICICI's columns, with no IFSC for its own accounts", () => {
    expect(bankRows(spec("icici"), input)).toEqual([
      ["Amount", "Debit Account Number", "IFSC", "Beneficiary Account Number", "Beneficiary Name", "Remarks for Client", "Remarks for Beneficiary"],
      ["38250.00", "001234567890", "", "000111222333", "Asha D Souza", "Salary December 2026", "Salary December 2026"],
      ["250000.50", "001234567890", "HDFC0000002", "50100000000001", "Bala K", "Salary December 2026", "Salary December 2026"],
    ]);
  });
  it("uses the bank's own codes, dates and separator, and never lets a value break a column", () => {
    const own = layoutSpec.parse({ ...spec("general"), format: "txt", separator: "|", headings: false, dateStyle: "DD-MMM-YYYY", rtgs: "R", neft: "N", same: "I", columns: [{ field: "MODE", heading: "" }, { field: "ACCOUNT", heading: "" }, { field: "DATE", heading: "" }, { field: "TEXT", heading: "", text: "A|B" }, { field: "CODE", heading: "" }] });
    expect(bankText(own, bankRows(own, input))).toBe("I|000111222333|31-Dec-2026|A B|EMP-001\r\nR|50100000000001|31-Dec-2026|A B|EMP-002\r\n");
    expect(["DD/MM/YYYY", "DD-MM-YYYY", "YYYY-MM-DD", "DDMMYYYY"].map((s) => dateIn("2026-12-31", s as "DDMMYYYY"))).toEqual(["31/12/2026", "31-12-2026", "2026-12-31", "31122026"]);
  });
  it("cleans names and account numbers", () => {
    expect(plainText("  José   Pérez-Núñez & Co. ", 14)).toBe("Jose Perez Nun");
    expect(cleanAccount(" 5010 0000-0000 01 ")).toBe("50100000000001");
  });
});
