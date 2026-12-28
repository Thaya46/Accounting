import Link from "next/link";
import { randomUUID } from "node:crypto";
import { Landmark } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { ApiError } from "@/lib/errors";
import { dec, formatMoney } from "@/lib/money";
import { isMoneyAccount } from "@/lib/accounting/account-roles";
import { draftReturn, listChallans, listReturns, recentPeriods, type ReturnDraft } from "@/lib/accounting/gst-payments";
import { gstr3bFile, type Gstr3bFile } from "@/lib/accounting/gstr3b-file";
import { daysBetween as daysFrom, HEAD_LABEL, HEADS, headsOf, MINOR_LABEL, MINORS, MONTH_RE, periodBounds, periodLabel, pmt06DueDate, QUARTER_RE, sumHeads, type Head, type Heads } from "@/lib/accounting/gst-setoff";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { GstTabs } from "../tabs";
import { returnInputFrom, type Search } from "./input";
import { PortalFile } from "./portal-file";
import { cancelChallanAction, cancelReturnAction, fileReturnAction, recordChallanAction, setReturnFrequency } from "./actions";

export const metadata = { title: "Pay GST and file GSTR-3B" };

const inr = (v: string | number) => formatMoney(String(v), "INR", { decimals: true });
const nonZero = (h: Heads<string>) => HEADS.some((k) => !dec(h[k]).isZero());

export default async function PayAndFile({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Search> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const sp = await searchParams;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const month = MONTH_RE.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const regs = await prisma.gstRegistration.findMany({ where: { workspaceId: ws }, orderBy: { gstin: "asc" } });
  const selected = regs.find((r) => r.id === sp.registration) ?? regs.find((r) => r.scheme === "REGULAR") ?? regs[0] ?? null;
  const regular = selected?.scheme === "REGULAR" ? selected : null;
  const can = (p: string) => ctx.permissions.has(p as never);

  let draft: ReturnDraft | null = null;
  let draftError: string | null = null;
  let file: Gstr3bFile | null = null;
  let fileError: string | null = null;
  let periods: string[] = [];
  if (regular) {
    periods = recentPeriods(regular.returnFrequency, today);
    const filed = await prisma.gstReturn.findMany({ where: { workspaceId: ws, registrationId: regular.id, status: "FILED" }, select: { period: true } });
    const latestEnd = filed.map((f) => periodBounds(f.period).to).sort().at(-1);
    const next = latestEnd ? periods.find((p) => periodBounds(p).from === latestEnd) : undefined;
    const quarterly = regular.returnFrequency === "QUARTERLY";
    const fits = (p?: string) => Boolean(p && (quarterly ? QUARTER_RE.test(p) : MONTH_RE.test(p)));
    const period = fits(sp.period) ? sp.period! : next && periodBounds(next).to <= today ? next : (periods.find((p) => periodBounds(p).to <= today) ?? periods[0]);
    if (!periods.includes(period)) periods = [period, ...periods];
    const input = returnInputFrom(sp, regular.id, period, today);
    try {
      draft = await draftReturn(ctx, input);
    } catch (e) {
      draftError = e instanceof Error ? e.message : "Couldn't work out the return.";
      draft = await draftReturn(ctx, { registration: regular.id, period, filedOn: today }).catch(() => null);
    }
    // The file for the portal: for a period that is over and not recorded as filed yet.
    if (draft && !draftError && !draft.filed && periodBounds(period).to <= today && can("DATA_EXPORT")) {
      file = await gstr3bFile(ctx, input, draft).catch((e) => {
        console.error("[gst] GSTR-3B file failed", e);
        fileError = e instanceof ApiError ? e.message : "Try again in a moment.";
        return null;
      });
    }
  }
  const [challans, returns, banks] = regular
    ? await Promise.all([
        listChallans(ws, regular.id),
        listReturns(ws, regular.id),
        prisma.account.findMany({ where: { workspaceId: ws, isActive: true, type: "ASSET" }, select: { id: true, name: true, type: true, subtype: true, partyType: true, code: true }, orderBy: { name: "asc" } }),
      ])
    : [[], [], []];
  const bankAccounts = banks.filter((b) => isMoneyAccount(b));
  const latestFiled = returns.find((r) => r.status === "FILED") ?? null;
  const f = draft?.figures;
  const late = draft ? daysFrom(draft.dueDate, draft.filedOn) : 0;
  const owed = f ? HEADS.map((h) => ({ h, owed: dec(f.output[h]).plus(dec(f.reverseCharge[h])) })) : [];

  // What a new challan should pay, head by head: the cash still missing for tax, then interest, then the fee.
  const prefill = (h: Head) => {
    if (!draft || !f) return { tax: "", interest: "", fee: "" };
    let left = dec(draft.cashBalance[h]);
    const take = (need: string) => {
      const n = dec(need);
      const short = n.gt(left) ? n.minus(left.gt(0) ? left : dec(0)) : dec(0);
      left = left.minus(n);
      return short.gt(0) ? short.toFixed(2) : "";
    };
    return { tax: take(f.cashTax[h]), interest: take(f.interest[h]), fee: take(f.fee[h]) };
  };
  const keep: Record<string, string> = draft
    ? {
        registration: draft.registration.id, period: draft.period, filedOn: draft.filedOn, exempt: sp.exempt ?? "", total: sp.total ?? "", nonBusiness: sp.nonBusiness === "1" ? "1" : "", rule42Year: sp.rule42Year === "skip" ? "skip" : "",
        turnover: sp.turnover ?? "", ...Object.fromEntries(HEADS.flatMap((h) => ["opening", "interest", "fee"].map((p) => [`${p}_${h}`, sp[`${p}_${h}`] ?? ""]))),
      }
    : {};

  return (
    <>
      <PageHeader
        title="Pay GST and file GSTR-3B"
        description="Works out the return from your books: the tax owed, input credit by table 4, credit to reverse under rules 42 and 37, the set-off against credit and what must be paid in cash. Record the challans you pay, then file: the set-off is booked for you."
        actions={
          selected && (
            <form className="flex flex-wrap items-center gap-2">
              {regs.length > 1 ? (
                <select name="registration" defaultValue={selected.id} aria-label="Registration" className="h-9 rounded-lg border border-input bg-card px-2 font-mono text-sm">
                  {regs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.gstin}
                    </option>
                  ))}
                </select>
              ) : (
                <input type="hidden" name="registration" value={selected.id} />
              )}
              <input type="hidden" name="month" value={month} />
              {regular && (
                <select name="period" defaultValue={draft?.period} aria-label="Return period" className="h-9 rounded-lg border border-input bg-card px-2 text-sm">
                  {periods.map((p) => (
                    <option key={p} value={p}>
                      {periodLabel(p)}
                    </option>
                  ))}
                </select>
              )}
              <button className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted">View</button>
            </form>
          )
        }
      />
      <GstTabs workspaceId={ws} current="PAYMENT" month={month} registration={selected?.id} />

      {!selected ? (
        <Card>
          <EmptyState icon={Landmark} title="Add your GST registration first" description="Returns are filed per GSTIN. Add yours on the GSTR-1 and 3B page." />
        </Card>
      ) : !regular ? (
        <Alert variant="info">{selected.gstin} is under the composition scheme: it pays tax on turnover each quarter with CMP-08, on the GSTR-1 and 3B page, and files no GSTR-3B.</Alert>
      ) : !draft || !f ? (
        <Alert variant="danger">{draftError ?? "Couldn't work out the return."}</Alert>
      ) : (
        <div className="grid gap-6">
          {draftError && <Alert variant="warning">{draftError} The figures below ignore what you changed.</Alert>}

          <Card className="overflow-hidden">
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>GSTR-3B for {draft.label}</CardTitle>
                  <CardDescription>
                    {regular.gstin} · {regular.returnFrequency === "QUARTERLY" ? "quarterly (QRMP)" : "monthly"} · due {formatDate(draft.dueDate)}
                    {!draft.filed && (late > 0 ? ` · filing on ${formatDate(draft.filedOn)} is ${late} day${late === 1 ? "" : "s"} late` : ` · filing on ${formatDate(draft.filedOn)}`)}
                  </CardDescription>
                </div>
                {draft.filed ? <Badge variant="success">Filed {formatDate(draft.filed.filedOn)}{draft.filed.arn ? ` · ARN ${draft.filed.arn}` : ""}</Badge> : <Badge variant={draft.blocked ? "muted" : "warning"}>Not filed</Badge>}
              </div>
              {regular.returnFrequency === "QUARTERLY" && QUARTER_RE.test(draft.period) && (
                <p className="text-xs text-muted-foreground">
                  Under QRMP, tax for the first two months is paid with PMT-06 by {draft.period && `${formatDate(pmt06DueDate(periodBounds(draft.period).from.slice(0, 7)))} and ${formatDate(pmt06DueDate(addMonth(periodBounds(draft.period).from.slice(0, 7))))}`}. Record those challans here; the return uses the cash ledger when it is filed.
                </p>
              )}
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-6">
              {draft.blocked && !draft.filed && <Alert variant="info">{draft.blocked}</Alert>}

              <section>
                <h3 className="mb-2 text-sm font-semibold">Tax owed (table 3.1)</h3>
                <HeadTable
                  rows={[
                    { label: "Output tax on sales, less credit notes", sub: "3.1(a) and (b)", v: f.output },
                    { label: "Reverse charge on purchases", sub: "3.1(d): paid in cash only", v: f.reverseCharge },
                  ]}
                />
              </section>

              <section>
                <h3 className="mb-2 text-sm font-semibold">Input tax credit (table 4)</h3>
                <HeadTable
                  rows={[
                    { label: "4A(1) Import of goods", sub: "IGST on bills of entry", v: f.table4.a1 },
                    { label: "4A(2) Import of services", sub: "reverse charge on foreign-currency bills", v: f.table4.a2 },
                    { label: "4A(3) Other reverse charge", v: f.table4.a3 },
                    { label: "4A(5) All other credit", sub: "includes blocked credit (taken back in 4B(1)) and credit reclaimed", v: f.table4.a5 },
                    { label: "4B(1) Reversed: rules 42 and 43, section 17(5)", v: f.table4.b1, minus: true },
                    { label: "4B(2) Reversed: others (rule 37)", v: f.table4.b2, minus: true },
                    { label: "4C Net credit available", v: f.table4.c, strong: true },
                    { label: "4D(1) Reclaimed, reversed in an earlier period", sub: "shown for information; already in 4A(5)", v: f.table4.d1 },
                  ]}
                />
              </section>

              {(nonZero(f.rule42.common) || nonZero(f.rule42.reverse)) && (
                <section className="rounded-lg border bg-muted/30 p-3 text-sm">
                  <h3 className="mb-1 font-semibold">Rule 42: common credit</h3>
                  <p className="text-muted-foreground">
                    Credit on bills marked common: {inr(sumHeads(headsOf(f.rule42.common)).toFixed(2))}. Exempt turnover {inr(f.rule42.exempt)} of {inr(f.rule42.total)} in the period (
                    {(Number(f.rule42.ratio) * 100).toFixed(2)}%){f.rule42.nonBusiness ? ", plus 5% for non-business use" : ""}: {inr(sumHeads(headsOf(f.rule42.reverse)).toFixed(2))} is reversed in 4B(1) and booked as an expense. Recalculate for the whole year by the September return after the year ends.
                  </p>
                </section>
              )}

              {f.rule42Year && (() => {
                const y = f.rule42Year;
                const diff = sumHeads(headsOf(y.difference));
                const toggle = new URLSearchParams({ ...keep, rule42Year: y.included ? "skip" : "" });
                return (
                  <section className="rounded-lg border bg-muted/30 p-3 text-sm">
                    <h3 className="mb-1 font-semibold">Rule 42 year-end: FY {y.year} worked out again</h3>
                    <p className="text-muted-foreground">
                      Common credit for the year {inr(sumHeads(headsOf(y.common)).toFixed(2))}; exempt turnover {inr(y.exempt)} of {inr(y.total)} ({(Number(y.ratio) * 100).toFixed(2)}%){y.nonBusiness ? ", plus 5% for non-business use" : ""}
                      {y.fromBooks ? ` (${y.fromBooks} month${y.fromBooks === 1 ? "" : "s"} from the books, with no GSTR-3B filed in BIZACC)` : ""}. The year calls for {inr(sumHeads(headsOf(y.annual)).toFixed(2))} reversed; its returns reversed {inr(sumHeads(headsOf(y.reversed)).toFixed(2))}.{" "}
                      {!y.included
                        ? "Left out of this return: you've done it outside BIZACC. Filing this return records the year as done."
                        : diff.gt(0)
                          ? `${inr(diff.toFixed(2))} more is reversed in 4B(1), with interest of ${inr(sumHeads(headsOf(y.interest)).toFixed(2))} from 1 April (section 50(1)) added to this return's interest.`
                          : diff.lt(0)
                            ? `${inr(diff.neg().toFixed(2))} was reversed beyond the year's share: it's claimed back in 4A(5), without interest.`
                            : "Nothing more to reverse or claim back; it's recorded as done."}{" "}
                      It must be in a return by the September one after the year.
                    </p>
                    <a href={`?${toggle}`} className="mt-1 inline-block text-xs font-medium text-primary underline underline-offset-4">
                      {y.included ? "Leave it out: done outside BIZACC" : "Include it in this return"}
                    </a>
                  </section>
                );
              })()}

              {f.rule37.length > 0 && (
                <section>
                  <h3 className="mb-2 text-sm font-semibold">Rule 37: bills unpaid 180 days after their date</h3>
                  <BillTable workspaceId={ws} rows={f.rule37.map((r) => ({ id: r.transactionId, number: r.number, party: r.party, date: r.date, note: `${inr(r.unpaid)} of ${inr(r.owed)} unpaid`, v: r.reverse }))} />
                  <p className="mt-1 text-xs text-muted-foreground">The credit moves to “Input Credit Held: Unpaid Suppliers” and comes back in the return for the period the supplier is paid. Interest under section 50 on credit already used isn't worked out: add it under interest if you owe it.</p>
                </section>
              )}
              {f.reclaims.length > 0 && (
                <section>
                  <h3 className="mb-2 text-sm font-semibold">Rule 37: credit coming back now the supplier is paid</h3>
                  <BillTable workspaceId={ws} rows={f.reclaims.map((r) => ({ id: r.transactionId, number: r.number, party: r.party, date: r.date, note: `unpaid ${inr(r.unpaidThen)} then, ${inr(r.unpaidNow)} now`, v: r.back }))} />
                </section>
              )}

              <section>
                <h3 className="mb-2 text-sm font-semibold">Set-off and cash</h3>
                <div className="overflow-x-auto">
                  <Table>
                    <THead>
                      <TR>
                        <TH className="pl-0"> </TH>
                        {HEADS.map((h) => (
                          <TH key={h} className="text-right">
                            {HEAD_LABEL[h]}
                          </TH>
                        ))}
                      </TR>
                    </THead>
                    <TBody>
                      <Row label="Tax owed" values={Object.fromEntries(owed.map((o) => [o.h, o.owed.toFixed(2)])) as Heads<string>} />
                      <Row label={f.openingEntered ? (draft.filed ? "Credit brought in (entered for the first return)" : "Credit brought in (enter it below for the first return)") : `Credit brought in from ${draft.previous?.label}`} values={f.opening} />
                      <Row label="Credit available (brought in plus 4C)" values={f.credit} />
                      <Row label="Paid from credit" values={Object.fromEntries(HEADS.map((h) => [h, sumHeads(headsOf(Object.fromEntries(HEADS.map((c) => [c, f.used[c][h]])))).toFixed(2)])) as Heads<string>} detail={usedDetail(f.used)} />
                      {nonZero(f.shortfall) && <Row label="Reversals beyond the credit, paid in cash" values={f.shortfall} />}
                      <Row label="Tax paid in cash" values={f.cashTax} strong />
                      <Row label={`Interest (18% a year from ${formatDate(draft.dueDate)})`} values={f.interest} />
                      <Row label="Late fee" values={f.fee} />
                      <Row label={draft.filed ? "Paid from the cash ledger" : "Cash needed"} values={f.cashUsed} strong />
                      {!draft.filed && <Row label="In the cash ledger now" values={draft.cashBalance} />}
                      {nonZero(draft.cashShort) && <Row label="Still to pay by challan" values={draft.cashShort} danger />}
                      <Row label="Credit carried forward" values={f.closing} />
                    </TBody>
                  </Table>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  IGST credit is used first: on IGST, then on CGST and SGST where their own credit falls short. CGST credit pays CGST then IGST; SGST credit pays SGST then IGST, only once CGST credit is used up. Reverse charge, interest and fees are paid in cash.
                </p>
              </section>

              {!draft.filed && (
                <details className="rounded-lg border p-3" open={Boolean(draftError)}>
                  <summary className="cursor-pointer text-sm font-medium">Change the filing date, turnover, interest or fee</summary>
                  <form className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <input type="hidden" name="registration" value={draft.registration.id} />
                    <input type="hidden" name="period" value={draft.period} />
                    <input type="hidden" name="month" value={month} />
                    <FormField label="Filed on" htmlFor="w-filed">
                      <Input id="w-filed" type="date" name="filedOn" defaultValue={draft.filedOn} max={today} />
                    </FormField>
                    <FormField label="Exempt turnover (rule 42 E)" htmlFor="w-exempt" hint={`From the books: ${inr(f.turnover.exempt)}`}>
                      <Input id="w-exempt" name="exempt" inputMode="decimal" defaultValue={sp.exempt ?? ""} className="tabular" />
                    </FormField>
                    <FormField label="Total turnover (rule 42 F)" htmlFor="w-total" hint={`From the books: ${inr(f.turnover.total)}`}>
                      <Input id="w-total" name="total" inputMode="decimal" defaultValue={sp.total ?? ""} className="tabular" />
                    </FormField>
                    <FormField label="Last year's turnover" htmlFor="w-turnover" hint="Caps the late fee. Empty: the highest cap.">
                      <Input id="w-turnover" name="turnover" inputMode="decimal" defaultValue={sp.turnover ?? ""} className="tabular" />
                    </FormField>
                    <label className="flex items-start gap-2 text-sm sm:col-span-2 lg:col-span-4">
                      <input type="checkbox" name="nonBusiness" value="1" defaultChecked={sp.nonBusiness === "1"} className="mt-0.5 size-4 accent-[var(--primary)]" />
                      <span>Common credit is also partly used for non-business purposes (reverse 5% more, rule 42 D2)</span>
                    </label>
                    {f.openingEntered && <HeadInputs prefix="opening" label="Credit in the portal's credit ledger before this return" sp={sp} />}
                    <HeadInputs prefix="interest" label="Interest (leave empty to work it out)" sp={sp} />
                    <HeadInputs prefix="fee" label="Late fee (leave empty to work it out)" sp={sp} />
                    <div className="sm:col-span-2 lg:col-span-4">
                      <Button type="submit" variant="outline">
                        Work it out again
                      </Button>
                    </div>
                  </form>
                </details>
              )}

              {fileError && <Alert variant="warning">The file for the GST portal couldn&apos;t be made. {fileError}</Alert>}
              {file && <PortalFile file={file} href={(tables) => `/api/w/${ws}/gst/gstr3b?${new URLSearchParams({ ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v)), ...(tables ? { tables } : {}) })}`} />}

              {!draft.filed && !draft.blocked && can("TRANSACTION_POST") && (
                <ActionForm action={fileReturnAction.bind(null, ws)} className="grid gap-4 rounded-lg border p-4 sm:grid-cols-3">
                  {Object.entries(keep).map(([k, v]) => (
                    <input key={k} type="hidden" name={k} value={v} />
                  ))}
                  <input type="hidden" name="requestId" value={randomUUID()} />
                  <div className="sm:col-span-3">
                    <h3 className="text-sm font-semibold">Filed it on the portal? Record it</h3>
                    <p className="text-xs text-muted-foreground">
                      Books {sumHeads(headsOf(f.table4.b1)).plus(sumHeads(headsOf(f.table4.b2))).gt(0) || f.reclaims.length ? `the credit reversals on ${formatDate(periodBounds(draft.period).last)} and ` : ""}the set-off on {formatDate(draft.filedOn)}: tax owed cleared by the credit used and the cash ledger.
                    </p>
                  </div>
                  <FormField label="GST payable ledger" htmlFor="r-out">
                    <NativeSelect id="r-out" name="outputLedger" defaultValue={f.ledgers.output ?? ""}>
                      {draft.ledgerOptions.output.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                          {o.uses ? ` · used ${o.uses}×` : ""}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="GST credit ledger" htmlFor="r-in">
                    <NativeSelect id="r-in" name="inputLedger" defaultValue={f.ledgers.input ?? ""}>
                      {draft.ledgerOptions.input.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                          {o.uses ? ` · used ${o.uses}×` : ""}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="ARN" htmlFor="r-arn" hint="From the filing acknowledgement.">
                    <Input id="r-arn" name="arn" maxLength={15} className="font-mono uppercase" autoComplete="off" />
                  </FormField>
                  {(draft.ledgerOptions.output.filter((o) => o.uses).length > 1 || draft.ledgerOptions.input.filter((o) => o.uses).length > 1) && (
                    <Alert variant="warning" className="sm:col-span-3">This period's invoices or bills used more than one GST ledger. The set-off goes to the ledgers chosen here; move the rest with a journal if needed.</Alert>
                  )}
                  {nonZero(draft.cashShort) && <Alert variant="warning" className="sm:col-span-3">The cash ledger is short. Record the challan below first.</Alert>}
                  <label className="flex items-start gap-2 text-sm sm:col-span-3">
                    <input type="checkbox" name="confirmed" className="mt-0.5 size-4 accent-[var(--primary)]" />
                    <span>The return for {draft.label} was filed on the portal with these figures.</span>
                  </label>
                  <div className="sm:col-span-3">
                    <SubmitButton>File return in the books</SubmitButton>
                  </div>
                </ActionForm>
              )}
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Electronic cash ledger</CardTitle>
              <CardDescription>
                Challans (PMT-06) paid on the portal. Each is booked as Dr GST Electronic Cash Ledger, Cr the bank; filing a return pays tax, interest and fees from it. Balance now:{" "}
                {HEADS.map((h) => `${HEAD_LABEL[h]} ${inr(draft!.cashBalance[h])}`).join(" · ")}.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-6">
              {can("TRANSACTION_CREATE") && (
                <ActionForm action={recordChallanAction.bind(null, ws)} className="grid gap-4 rounded-lg border p-4 sm:grid-cols-4">
                  <input type="hidden" name="registration" value={regular.id} />
                  <input type="hidden" name="requestId" value={randomUUID()} />
                  <FormField label="CPIN" htmlFor="c-cpin" required>
                    <Input id="c-cpin" name="cpin" required inputMode="numeric" maxLength={14} className="font-mono" autoComplete="off" />
                  </FormField>
                  <FormField label="CIN" htmlFor="c-cin" hint="From the bank, once paid.">
                    <Input id="c-cin" name="cin" maxLength={18} className="font-mono uppercase" autoComplete="off" />
                  </FormField>
                  <FormField label="Paid on" htmlFor="c-date" required>
                    <Input id="c-date" type="date" name="date" required defaultValue={today} max={today} />
                  </FormField>
                  <FormField label="Paid from" htmlFor="c-bank" required>
                    <NativeSelect id="c-bank" name="account" required>
                      <option value="">Choose…</option>
                      {bankAccounts.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <div className="overflow-x-auto sm:col-span-4">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-xs text-muted-foreground">
                          <th className="py-1 pr-2 font-medium">Head</th>
                          {MINORS.map((m) => (
                            <th key={m} className="py-1 pr-2 font-medium">
                              {MINOR_LABEL[m]}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {HEADS.map((h) => {
                          const p = prefill(h);
                          return (
                            <tr key={h}>
                              <td className="py-1 pr-2 font-medium">{HEAD_LABEL[h]}</td>
                              {MINORS.map((m) => (
                                <td key={m} className="py-1 pr-2">
                                  <Input name={`${h}_${m}`} inputMode="decimal" aria-label={`${HEAD_LABEL[h]} ${MINOR_LABEL[m]}`} defaultValue={(p as Record<string, string>)[m] ?? ""} className="h-8 min-w-24 tabular" />
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <p className="mt-1 text-xs text-muted-foreground">Filled in with what this return still needs in cash; change it to what the challan says.</p>
                  </div>
                  <div className="sm:col-span-4">
                    <SubmitButton variant="outline">Record challan</SubmitButton>
                  </div>
                </ActionForm>
              )}
              {challans.length > 0 && (
                <Table>
                  <THead>
                    <TR>
                      <TH className="pl-0">Paid on</TH>
                      <TH>CPIN / CIN</TH>
                      <TH>Heads</TH>
                      <TH className="text-right">Total</TH>
                      <TH>Status</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {challans.map((c) => {
                      const live = c.status !== "REVERSED" && c.status !== "REJECTED";
                      return (
                        <TR key={c.id}>
                          <TD className="pl-0 whitespace-nowrap">
                            {formatDate(c.date)}
                            <span className="block text-xs text-muted-foreground">{c.createdByName}</span>
                          </TD>
                          <TD className="font-mono text-xs">
                            {c.cpin}
                            {c.cin && <span className="block">{c.cin}</span>}
                          </TD>
                          <TD className="text-xs tabular">{HEADS.filter((h) => !dec(c.heads[h]).isZero()).map((h) => `${HEAD_LABEL[h]} ${inr(c.heads[h])}`).join(" · ")}</TD>
                          <TD className="text-right tabular">
                            <Link href={`/w/${ws}/transactions/${c.transactionId}`} className="text-primary hover:underline">
                              {inr(c.total)}
                            </Link>
                          </TD>
                          <TD>
                            <Badge variant={c.status === "POSTED" ? "success" : live ? "warning" : "muted"}>{c.status === "POSTED" ? "Posted" : live ? "Waiting for approval" : "Cancelled"}</Badge>
                            {live && can("TRANSACTION_REVERSE") && (
                              <ActionForm action={cancelChallanAction.bind(null, ws, c.id)} className="mt-2 flex flex-wrap items-end gap-2">
                                <Input name="reason" placeholder="Reason" className="h-8 w-36" required maxLength={200} />
                                <SubmitButton variant="outline" size="sm">
                                  Cancel
                                </SubmitButton>
                              </ActionForm>
                            )}
                          </TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Returns filed in BIZACC</CardTitle>
              <CardDescription>Only the latest can be cancelled: its journals are reversed and its cash goes back into the cash ledger.</CardDescription>
            </CardHeader>
            {returns.length === 0 ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">None yet. The first return you file here takes the credit balance you enter; later ones carry it forward.</p>
              </CardContent>
            ) : (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Period</TH>
                    <TH>Filed on</TH>
                    <TH className="text-right">Credit used</TH>
                    <TH className="text-right">Cash</TH>
                    <TH className="text-right">Interest and fee</TH>
                    <TH>Entries</TH>
                    <TH className="pr-6">Status</TH>
                  </TR>
                </THead>
                <TBody>
                  {returns.map((r) => (
                    <TR key={r.id}>
                      <TD className="pl-6">
                        <Link href={`/w/${ws}/gst/payment?registration=${regular.id}&period=${r.period}&month=${month}`} className="text-primary hover:underline">
                          {r.label}
                        </Link>
                        {r.arn && <span className="block font-mono text-xs text-muted-foreground">{r.arn}</span>}
                      </TD>
                      <TD className="whitespace-nowrap">
                        {formatDate(r.filedOn)}
                        <span className="block text-xs text-muted-foreground">{r.createdByName}</span>
                      </TD>
                      <TD className="text-right tabular">{inr(r.creditUsed)}</TD>
                      <TD className="text-right tabular">{inr(r.cash)}</TD>
                      <TD className="text-right tabular">{inr(dec(r.interest).plus(dec(r.fee)).toFixed(2))}</TD>
                      <TD className="text-xs">
                        {[r.reversal && { t: r.reversal, l: "Reversals" }, r.journal && { t: r.journal, l: "Set-off" }].filter(Boolean).map((x) => (
                          <Link key={x!.t.id} href={`/w/${ws}/transactions/${x!.t.id}`} className="mr-2 text-primary hover:underline">
                            {x!.l} #{x!.t.number}
                          </Link>
                        ))}
                      </TD>
                      <TD className="pr-6">
                        <Badge variant={r.status === "FILED" ? "success" : "muted"}>{r.status === "FILED" ? "Filed" : "Cancelled"}</Badge>
                        {r.id === latestFiled?.id && can("TRANSACTION_REVERSE") && (
                          <ActionForm action={cancelReturnAction.bind(null, ws, r.id)} className="mt-2 flex flex-wrap items-end gap-2">
                            <Input name="reason" placeholder="Reason" className="h-8 w-36" required maxLength={200} />
                            <SubmitButton variant="outline" size="sm">
                              Cancel
                            </SubmitButton>
                          </ActionForm>
                        )}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>

          {can("SETTINGS_MANAGE") && (
            <Card>
              <CardHeader>
                <CardTitle>How often {regular.gstin} files</CardTitle>
                <CardDescription>Quarterly (QRMP) is open to registrations with turnover up to ₹5 crore: GSTR-3B each quarter, tax for the first two months paid with PMT-06.</CardDescription>
              </CardHeader>
              <CardContent>
                <ActionForm action={setReturnFrequency.bind(null, ws)} className="flex flex-wrap items-end gap-3">
                  <input type="hidden" name="registration" value={regular.id} />
                  <FormField label="GSTR-3B" htmlFor="q-frequency">
                    <NativeSelect id="q-frequency" name="frequency" defaultValue={regular.returnFrequency}>
                      <option value="MONTHLY">Monthly</option>
                      <option value="QUARTERLY">Quarterly (QRMP)</option>
                    </NativeSelect>
                  </FormField>
                  <SubmitButton variant="outline">Save</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </>
  );
}

function addMonth(month: string) {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function usedDetail(used: Record<Head, Heads<string>>) {
  const parts: string[] = [];
  for (const from of HEADS) for (const to of HEADS) if (!dec(used[from][to]).isZero()) parts.push(`${HEAD_LABEL[from]} credit → ${HEAD_LABEL[to]} ${inr(used[from][to])}`);
  return parts.join(" · ");
}

function HeadTable({ rows }: { rows: { label: string; sub?: string; v: Heads<string>; minus?: boolean; strong?: boolean }[] }) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <THead>
          <TR>
            <TH className="pl-0"> </TH>
            {HEADS.map((h) => (
              <TH key={h} className="text-right">
                {HEAD_LABEL[h]}
              </TH>
            ))}
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.label} className={r.strong ? "font-semibold" : undefined}>
              <TD className="pl-0">
                {r.label}
                {r.sub && <span className="block text-xs font-normal text-muted-foreground">{r.sub}</span>}
              </TD>
              {HEADS.map((h) => (
                <TD key={h} className="text-right tabular">
                  {dec(r.v[h]).isZero() ? <span className="text-muted-foreground">—</span> : `${r.minus ? "−" : ""}${inr(r.v[h])}`}
                </TD>
              ))}
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function Row({ label, values, detail, strong, danger }: { label: string; values: Heads<string>; detail?: string; strong?: boolean; danger?: boolean }) {
  return (
    <TR className={strong ? "font-semibold" : undefined}>
      <TD className="pl-0">
        {label}
        {detail && <span className="block text-xs font-normal text-muted-foreground">{detail}</span>}
      </TD>
      {HEADS.map((h) => (
        <TD key={h} className={`text-right tabular ${danger && dec(values[h]).gt(0) ? "text-expense" : ""}`}>
          {dec(values[h]).isZero() ? <span className="text-muted-foreground">—</span> : inr(values[h])}
        </TD>
      ))}
    </TR>
  );
}

function BillTable({ workspaceId, rows }: { workspaceId: string; rows: { id: string; number: string; party: string; date: string; note: string; v: Heads<string> }[] }) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <THead>
          <TR>
            <TH className="pl-0">Bill</TH>
            <TH>Supplier</TH>
            {HEADS.map((h) => (
              <TH key={h} className="text-right">
                {HEAD_LABEL[h]}
              </TH>
            ))}
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.id}>
              <TD className="pl-0">
                <Link href={`/w/${workspaceId}/transactions/${r.id}`} className="text-primary hover:underline">
                  {r.number}
                </Link>
                <span className="block text-xs text-muted-foreground">{formatDate(r.date)}</span>
              </TD>
              <TD>
                {r.party}
                <span className="block text-xs text-muted-foreground">{r.note}</span>
              </TD>
              {HEADS.map((h) => (
                <TD key={h} className="text-right tabular">
                  {dec(r.v[h]).isZero() ? <span className="text-muted-foreground">—</span> : inr(r.v[h])}
                </TD>
              ))}
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function HeadInputs({ prefix, label, sp }: { prefix: string; label: string; sp: Search }) {
  return (
    <fieldset className="grid gap-2 sm:col-span-2 lg:col-span-4">
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {HEADS.map((h) => (
          <Input key={h} name={`${prefix}_${h}`} inputMode="decimal" placeholder={HEAD_LABEL[h]} aria-label={`${label}: ${HEAD_LABEL[h]}`} defaultValue={sp[`${prefix}_${h}`] ?? ""} className="tabular" />
        ))}
      </div>
    </fieldset>
  );
}
