import { extractDate } from "@/lib/ai/parser";
import { addDays, financialYearFor, financialYearRange, formatDate, parseISODate, startOfMonth, MONTH_NAMES } from "@/lib/dates";

/** What a search box question asks for: words to find, a period, amount limits, and "my". Pure, so it can be tested. */

const filler = new Set("a an the all any me show find search for list please get give what which who when are is was were did do does i we our us have has how much many number of in on at by from with to and but or records record entries entry details detail about during than rupees rupee rs inr total made so far till now see everything money new latest recent".split(" "));
const typos: Record<string, string> = {
  stationary: "stationery", recieved: "received", recieve: "receive", reciept: "receipt", reciepts: "receipts", chq: "cheque", chqs: "cheques", cheq: "cheque",
};

/** "sales" → "sale", "salaries" → "salar": the start both forms share, so either finds the other. */
export function stem(word: string) {
  if (!/^[a-z]{4,}$/.test(word)) return word;
  if (word.length >= 7 && word.endsWith("ies")) return word.slice(0, -3);
  return /[^sui]s$/.test(word) ? word.slice(0, -1) : word;
}

type Span = { from: string; to: string; matched: string };
const shiftMonths = (first: string, n: number) => {
  const d = parseISODate(first);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString().slice(0, 10);
};
const months = (first: string, n: number) => ({ from: first, to: addDays(shiftMonths(first, n), -1) });
const MONTHS = MONTH_NAMES.map((m) => m.toLowerCase());

/** The first period or date named in the text. */
export function periodIn(text: string, today: string, fyStartMonth: number): Span | null {
  const thisMonth = startOfMonth(today);
  const fy = financialYearFor(today, fyStartMonth);
  let m = /\b(this|current|last|previous|past|next)\s+(week|month|quarter|(?:financial |fiscal )?year|fy)\b/.exec(text);
  if (m) {
    const step = /this|current/.test(m[1]) ? 0 : m[1] === "next" ? 1 : -1;
    const matched = m[0];
    if (m[2] === "week") {
      const monday = addDays(today, -((parseISODate(today).getUTCDay() + 6) % 7) + step * 7);
      return { from: monday, to: addDays(monday, 6), matched };
    }
    if (m[2] === "month") return { ...months(shiftMonths(thisMonth, step), 1), matched };
    if (m[2] === "quarter") {
      const into = (Number(today.slice(5, 7)) - fyStartMonth + 12) % 3;
      return { ...months(shiftMonths(thisMonth, step * 3 - into), 3), matched };
    }
    const year = financialYearRange(fy.startYear + step, fyStartMonth);
    return { from: year.from, to: year.to, matched };
  }
  m = /\b(?:last|past)\s+(\d{1,3})\s+(days?|weeks?|months?)\b/.exec(text);
  if (m && Number(m[1]) > 0) {
    const n = Number(m[1]);
    if (m[2].startsWith("month")) return { from: shiftMonths(thisMonth, 1 - n), to: today, matched: m[0] };
    return { from: addDays(today, 1 - n * (m[2].startsWith("week") ? 7 : 1)), to: today, matched: m[0] };
  }
  m = /\b(?:fy|financial year|fiscal year)\s*(\d{4}|\d{2})\s*[-–/]\s*(\d{4}|\d{2})\b/.exec(text);
  if (m) {
    const start = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
    if (start >= 1990 && start <= 2100 && (start + 1) % 100 === Number(m[2]) % 100) {
      const year = financialYearRange(start, fyStartMonth);
      return { from: year.from, to: year.to, matched: m[0] };
    }
  }
  m = /\btomorrow\b/.exec(text);
  if (m) return { from: addDays(today, 1), to: addDays(today, 1), matched: m[0] };
  const date = extractDate(text, today);
  if (!date.assumed && date.matched && text.includes(date.matched)) return { from: date.date, to: date.date, matched: date.matched };
  // A month by name: the latest one that has begun, unless a year is given. "may" and short names also mean other things, so they need "in" or a year.
  m = /\b(in |for |of |since )?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:[\s,-]+(\d{4}))?/.exec(text);
  if (m && (m[1] || m[3] || (m[2] !== "may" && MONTHS.includes(m[2])))) {
    const month = MONTHS.findIndex((name) => name.startsWith(m![2].slice(0, 3)));
    const now = Number(today.slice(0, 4));
    const year = m[3] ? Number(m[3]) : month + 1 > Number(today.slice(5, 7)) ? now - 1 : now;
    return { ...months(`${year}-${String(month + 1).padStart(2, "0")}-01`, 1), matched: m[0] };
  }
  return null;
}

/** One period, or two joined: "from 1 Nov to 15 Nov", "between October and December". */
function rangeIn(text: string, today: string, fyStartMonth: number): Span | null {
  const joined = /\b(?:from|between)\s+(.+?)\s+(?:to|and|till|until)\s+(.+)$/.exec(text);
  if (joined) {
    const a = periodIn(joined[1], today, fyStartMonth), b = periodIn(joined[2], today, fyStartMonth);
    if (a && b && a.matched.trim() === joined[1].trim() && joined[2].trim().startsWith(b.matched.trim()) && a.from <= b.to) {
      const start = joined.index, end = text.indexOf(b.matched, start + joined[0].indexOf(joined[2])) + b.matched.length;
      return { from: a.from, to: b.to, matched: text.slice(start, end) };
    }
  }
  const since = /\bsince\s+(.+)$/.exec(text);
  if (since) {
    const a = periodIn(since[1], today, fyStartMonth);
    if (a && since[1].trim().startsWith(a.matched.trim()) && a.from <= today) return { from: a.from, to: today, matched: text.slice(since.index, text.indexOf(a.matched, since.index) + a.matched.length) };
  }
  return periodIn(text, today, fyStartMonth);
}

const UNIT: [RegExp, bigint][] = [[/^(k|thousand)/, 1000n], [/^(l|lakh|lac)/, 100000n], [/^cr/, 10000000n]];
const NUMBER = String.raw`(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(k|thousand|lakhs?|lacs?|crores?|cr)?\b`;
/** "1,000" → "1000", "1.5 lakh" → "150000". */
function plainAmount(digits: string, unit?: string) {
  const [whole, part = ""] = digits.replaceAll(",", "").split(".");
  const by = UNIT.find(([re]) => unit && re.test(unit))?.[1];
  if (!by) return part ? `${whole}.${part}` : whole;
  return (BigInt(whole) * by + (part ? (BigInt(part) * by) / 10n ** BigInt(part.length) : 0n)).toString();
}

export function searchIntent(input: string, today: string, fyStartMonth: number) {
  const typed = input.trim().slice(0, 240).toLowerCase();
  let text = typed.replace(/(\p{L})[’']s\b/gu, "$1").replace(/(\d),(?=(?:\d{2},)*\d{3}\b)/g, "$1");
  const rupees = /₹|\b(?:rupees?|rs|inr)\b/.test(text);
  const phrases: string[] = [];
  text = text.replace(/["“”]([^"“”]{2,})["“”]/g, (_, words: string) => (phrases.push(words.trim().replace(/\s+/g, " ")), " "));
  const mine = /\b(my|mine|by me)\b/.test(text);
  text = text.replace(/\b(my|mine|by me)\b/g, " ");

  const period = rangeIn(text, today, fyStartMonth);
  if (period) text = text.replace(period.matched, " ");

  const bounds: { comparison: string; amount: string }[] = [];
  text = text.replace(new RegExp(String.raw`\bbetween\s+${NUMBER}\s*(?:and|to|-)\s*${NUMBER}`, "g"), (_, a: string, au: string | undefined, b: string, bu: string | undefined) => {
    bounds.push({ comparison: "at least", amount: plainAmount(a, au ?? bu) }, { comparison: "at most", amount: plainAmount(b, bu) });
    return " ";
  });
  text = text.replace(new RegExp(String.raw`\b(over|above|more than|greater than|under|below|less than|at least|at most|exactly)\s*${NUMBER}`, "g"), (_, comparison: string, amount: string, unit?: string) => {
    bounds.push({ comparison, amount: plainAmount(amount, unit) });
    return " ";
  });

  // "INV/26-27/001" stays whole; "sales/purchases" is two words.
  const tokens = (text.match(/[\p{L}\p{N}]+(?:[-@./][\p{L}\p{N}]+)*/gu) ?? []).flatMap((t) => (t.includes("/") && !/\d/.test(t) ? t.split("/") : [t]));
  let words = tokens.filter((t) => !filler.has(t));
  if (!words.length && !phrases.length && !period && !bounds.length && !mine) words = tokens;
  const terms = [...new Set([...phrases, ...words.map((w) => stem(typos[w] ?? w))])];
  const at = period ? typed.indexOf(period.matched) : -1;
  return {
    mine,
    from: period?.from,
    to: period?.to,
    /** The same question for any date; undefined when it named none. */
    anyDate: at >= 0 ? `${typed.slice(0, at)} ${typed.slice(at + period!.matched.length)}`.replace(/\s+/g, " ").trim() || undefined : undefined,
    bounds,
    currency: rupees && bounds.length ? "INR" : undefined,
    terms,
  };
}
export type SearchIntent = ReturnType<typeof searchIntent>;

export const periodText = (from: string, to: string) => (from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`);

/** One wrong, missing, extra or swapped letter; two in a long word. */
function near(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return false;
  let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    [before, last] = [last, row];
  }
  return last[b.length] <= (b.length >= 7 ? 2 : 1);
}

const KNOWN = "sales purchase purchases expense expenses income receipt receipts payment payments transfer journal invoice invoices bills quotation orders customer customers supplier suppliers vendor vendors ledger ledgers account accounts category cheque cheques claim claims statement reconciliation stock item items batch godown asset assets employee employees salary payroll payslip leave budget project report reports overdue outstanding pending approved rejected reversed draft invitation import export audit today yesterday month quarter".split(" ");
/** The question with likely slips put right ("saels tody" → "sales today"), or null when there is nothing to offer. */
export function didYouMean(query: string): string | null {
  let changed = false;
  const out = query.trim().split(/\s+/).map((word) => {
    const w = word.toLowerCase();
    if (!/^[a-z]{4,}$/.test(w) || filler.has(w) || KNOWN.some((k) => k === w || stem(k) === w)) return word;
    const hit = KNOWN.find((k) => near(w, k));
    if (hit) changed = true;
    return hit ?? word;
  });
  return changed ? out.join(" ") : null;
}
