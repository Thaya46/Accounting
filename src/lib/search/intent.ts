import { extractDate } from "@/lib/ai/parser";
import { resolveDateRange } from "@/lib/transactions/filters";

const filler = new Set("a an the all any me show find search for list please get what which are is was were did do i we our have has how much of in on at by from with to and but records entries details about during than rupees rupee rs inr".split(" "));
const synonyms: Record<string,string> = {
  expenses:"expense", spending:"expense", spent:"expense", purchases:"expense", purchase:"expense",
  earned:"income", received:"income", transactions:"transaction", payments:"payment",
  accounts:"account", categories:"category", customers:"customer", vendors:"vendor",
  suppliers:"vendor", supplier:"vendor", members:"member", users:"member", journals:"journal", roles:"role", bills:"bill", reconciliations:"reconciliation", invitations:"invitation", approvals:"approval",
  imports:"import", exports:"export", stationary:"stationery",
};

export function searchIntent(input: string, today: string, fyStartMonth: number) {
  let text = input.trim().slice(0, 240).toLowerCase();
  const rupees = /₹|\b(?:rupees?|rs|inr)\b/.test(text);
  const mine = /\b(my|mine)\b/.test(text);
  text = text.replace(/\b(my|mine)\b/g, " ");
  const period = text.match(/\b(last month|this month|this financial year)\b/);
  let from: string | undefined, to: string | undefined;
  if (period) {
    const value = period[0];
    ({ from, to } = resolveDateRange({ range: value === "last month" ? "last-month" : value === "this month" ? "this-month" : "this-fy" }, today, fyStartMonth));
    text = text.replace(value, " ");
  } else {
    const date = extractDate(text, today);
    if (!date.assumed && date.matched && text.includes(date.matched)) {
      from = to = date.date;
      text = text.replace(date.matched, " ");
    }
  }
  const bounds: { comparison: string; amount: string }[] = [];
  text = text.replace(/\b(over|above|more than|greater than|under|below|less than|at least|at most|exactly)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)\b/g,
    (_, comparison: string, amount: string) => {
      bounds.push({ comparison, amount: amount.replaceAll(",", "") });
      return " ";
    });
  const terms = text.match(/[\p{L}\p{N}]+(?:[-@.][\p{L}\p{N}]+)*/gu) ?? [];
  return { mine, from, to, bounds, currency: rupees && bounds.length ? "INR" : undefined, terms: [...new Set(terms.filter(t => !filler.has(t)).map(t => synonyms[t] ?? t))] };
}
