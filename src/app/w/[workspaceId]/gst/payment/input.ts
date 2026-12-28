import { HEADS } from "@/lib/accounting/gst-setoff";
import type { ReturnInput } from "@/lib/accounting/gst-payments";

export type Search = Record<string, string | undefined>;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const amountOf = (v: string | undefined) => (v && AMOUNT.test(v.replace(/,/g, "")) ? v.replace(/,/g, "") : undefined);
const headsFrom = (sp: Search, prefix: string) => {
  const out = Object.fromEntries(HEADS.map((h) => [h, amountOf(sp[`${prefix}_${h}`]) ?? ""]));
  return Object.values(out).some(Boolean) ? out : undefined;
};

/** What someone changed on the page, from its address: the page and the file for the portal work from the same figures. */
export const returnInputFrom = (sp: Search, registration: string, period: string, today: string): ReturnInput => ({
  registration, period, filedOn: ISO.test(sp.filedOn ?? "") ? sp.filedOn! : today,
  opening: headsFrom(sp, "opening"), exempt: amountOf(sp.exempt), total: amountOf(sp.total), nonBusiness: sp.nonBusiness === "1",
  rule42Year: sp.rule42Year === "skip" ? "skip" : undefined,
  turnover: amountOf(sp.turnover), interest: headsFrom(sp, "interest"), fee: headsFrom(sp, "fee"), outputLedger: sp.outputLedger || undefined, inputLedger: sp.inputLedger || undefined,
});
