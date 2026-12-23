/** When a recurring invoice falls due, and what its {month} words become. No database here: forms use it too. */
import { addDays, isoDate, MONTH_NAMES, parseISODate } from "@/lib/dates";
import { occurrenceDate } from "./monthly";

export const FREQUENCIES = ["WEEKLY", "MONTHLY", "QUARTERLY", "HALF_YEARLY", "YEARLY"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const FREQUENCY_LABEL: Record<Frequency, string> = { WEEKLY: "Every week", MONTHLY: "Every month", QUARTERLY: "Every 3 months", HALF_YEARLY: "Every 6 months", YEARLY: "Every year" };
const MONTHS: Record<Exclude<Frequency, "WEEKLY">, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 };

/** The date of the invoice at `index` (0 is the first). The 31st falls on the last day of shorter months. */
export function recurringDate(first: string, frequency: Frequency, index: number): string {
  return frequency === "WEEKLY" ? addDays(first, 7 * index) : occurrenceDate(parseISODate(first), MONTHS[frequency] * index);
}

/** The next date, or null when it has ended: enough invoices, or past the last day. */
export function nextRecurringDate(s: { first: string; frequency: Frequency; index: number; occurrences: number | null; end: string | null }): string | null {
  if (s.occurrences !== null && s.index >= s.occurrences) return null;
  const date = recurringDate(s.first, s.frequency, s.index);
  return s.end && date > s.end ? null : date;
}

/** Dates from `index` on, up to and including `until`. */
export function datesDue(s: { first: string; frequency: Frequency; index: number; occurrences: number | null; end: string | null }, until: string, max = 60): string[] {
  const out: string[] = [];
  for (let index = s.index; out.length < max; index++) {
    const date = nextRecurringDate({ ...s, index });
    if (!date || date > until) break;
    out.push(date);
  }
  return out;
}

export const PLACEHOLDERS = [
  { word: "{month}", meaning: "the invoice's month, like January 2027" },
  { word: "{last month}", meaning: "the month before it, for work already done" },
  { word: "{year}", meaning: "its year" },
] as const;

/** "Rent for {month}" on an invoice of 1 January 2027 is "Rent for January 2027". */
export function fillPlaceholders(text: string, day: string): string {
  const d = parseISODate(isoDate(day));
  const month = (back: number) => {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1));
    return `${MONTH_NAMES[m.getUTCMonth()]} ${m.getUTCFullYear()}`;
  };
  return text.replace(/\{\s*last\s+month\s*\}/gi, month(1)).replace(/\{\s*month\s*\}/gi, month(0)).replace(/\{\s*year\s*\}/gi, String(d.getUTCFullYear()));
}
