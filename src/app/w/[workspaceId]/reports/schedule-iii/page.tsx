import * as React from "react";
import Link from "next/link";
import { SlidersHorizontal } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { perShare, scheduleThree, type AgeingRow, type NoteLine } from "@/lib/accounting/schedule-iii-report";
import { BALANCE_SHEET_FACE, figure, foldParties, HEADS, headTotal, isUnit, noteNumbers, PAYABLE_AGES, plainFigure, PROFIT_FACE, RECEIVABLE_AGES, UNITS, unitAllowed, usualUnit, type Head, type Party, type Unit } from "@/lib/accounting/schedule-iii";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { Decimal } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { ReportFrame } from "@/components/reports/statement";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";

export const metadata = { title: "Schedule III statements" };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Search> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const sp = await searchParams;
  const ws = ctx.workspace;
  const today = todayInTimeZone(ws.timeZone);
  const asked = Number(one(sp.year));
  const data = await scheduleThree(ctx, Number.isInteger(asked) && asked > 0 ? asked : null, today);
  const { now, last } = data;
  const askedUnit = one(sp.unit);
  const unit: Unit = isUnit(askedUnit) ? askedUnit : usualUnit(now.steps.income);
  const base = `/w/${ws.id}/reports/schedule-iii`;
  const href = (year: number, u: Unit) => `${base}?year=${year}&unit=${u}`;
  const f = (v: Decimal) => figure(v, unit);
  const numbers = noteNumbers(now.notes, last.notes);
  const company = ws.companyName || ws.name;
  const canMap = ctx.permissions.has("ACCOUNTS_MANAGE") || ctx.permissions.has("SETTINGS_MANAGE");
  const [asAt, asAtLast] = [formatDate(now.to), formatDate(last.to)];
  const noteLines = [...numbers.keys()].map((head) => ({ head, no: numbers.get(head)!, lines: bothYears(now.notes.get(head), last.notes.get(head)) }));
  const eps = [perShare(now.steps.profit, data.shareCount), perShare(last.steps.profit, data.shareCount)];

  const n = (v: Decimal) => plainFigure(v, unit);
  const csv: CsvRows = [
    ["Schedule III, Division I", company],
    ["Figures in", UNITS[unit].label],
    [],
    ["Balance sheet", "Note", now.to, last.to],
    ...BALANCE_SHEET_FACE.map((l) => (l.kind === "heading" ? [l.label] : l.kind === "total" ? [l.label, "", n(headTotal(now.totals, l.heads)), n(headTotal(last.totals, l.heads))] : [`${l.mark} ${HEADS[l.head]}`, numbers.get(l.head) ?? "", n(headTotal(now.totals, [l.head])), n(headTotal(last.totals, [l.head]))])),
    [],
    ["Statement of profit and loss", "Note", `${now.from} to ${now.to}`, `${last.from} to ${last.to}`],
    ...PROFIT_FACE.map((l) => (l.heading ? [l.label] : [l.label, l.head ? (numbers.get(l.head) ?? "") : "", n(l.step ? now.steps[l.step] : headTotal(now.totals, [l.head!])), n(l.step ? last.steps[l.step] : headTotal(last.totals, [l.head!]))])),
    ["XVI. Earnings per equity share (rupees)", "", eps[0] ?? "", eps[1] ?? ""],
    [],
    ["Notes"],
    ...noteLines.flatMap(({ head, no, lines }) => [[`${no}. ${HEADS[head]}`, "", now.to, last.to], ...lines.map((x) => [x.name, "", n(x.now), n(x.before)]), ["Total", "", n(headTotal(now.totals, [head])), n(headTotal(last.totals, [head]))], []]),
    ...ageingCsv("Trade receivables ageing", RECEIVABLE_AGES, now.receivables, now.to, n),
    ...ageingCsv("Trade receivables ageing", RECEIVABLE_AGES, last.receivables, last.to, n),
    ...ageingCsv("Trade payables ageing", PAYABLE_AGES, now.payables, now.to, n),
    ...ageingCsv("Trade payables ageing", PAYABLE_AGES, last.payables, last.to, n),
  ];

  const msme = (y: typeof now) => y.msmeDues;
  const others = (y: typeof now) => headTotal(y.totals, ["TRADE_PAYABLES"]).minus(y.msmeDues);

  return (
    <ReportFrame
      workspaceId={ws.id}
      title="Schedule III statements"
      description="Balance sheet, profit and loss and notes in the format of the Companies Act 2013, for companies on Accounting Standards (Division I)."
      companyName={company}
      periodLabel={`${data.partYear ? `Year so far, to ${asAt}` : `Year ended ${asAt}`} · ${UNITS[unit].short === "₹" ? "figures in rupees" : UNITS[unit].short}`}
      timeZone={ws.timeZone}
      actions={
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {canMap && (
            <Button asChild variant="outline" size="sm">
              <Link href={`${base}/headings`}>
                <SlidersHorizontal /> Change headings
              </Link>
            </Button>
          )}
          <ReportActions filename={`schedule-iii-${data.label.replace(/\s+/g, "-")}.csv`} rows={csv} />
        </div>
      }
      controls={
        <div className="space-y-3 print:hidden">
          <Choices label="Year" items={data.years.map((y) => ({ key: String(y.startYear), text: y.label, to: href(y.startYear, unit), on: y.startYear === data.startYear }))} />
          <Choices label="Figures in" items={(Object.keys(UNITS) as Unit[]).map((u) => ({ key: u, text: u === "rupees" ? "Rupees" : u[0].toUpperCase() + u.slice(1), to: href(data.startYear, u), on: u === unit }))} />
          {!unitAllowed(unit, now.steps.income) && (
            <Alert variant="info">
              {unit === "rupees"
                ? "Rupees are handy for checking. For the final statements the Act asks for rounded figures, so choose another unit before printing them."
                : `With this year's total income, the Act allows figures in ${now.steps.income.lt(1_000_000_000) ? "hundreds, thousands, lakhs or millions" : "lakhs, millions or crores"}.`}
            </Alert>
          )}
          {data.partYear && <Alert variant="info">This year isn&apos;t over, so it is shown up to today beside the whole of last year.</Alert>}
          {!(now.balanced && last.balanced) && <Alert variant="warning">The balance sheet doesn&apos;t balance. Check the opening balances in the trial balance first.</Alert>}
        </div>
      }
    >
      <Statement title="Balance sheet" columns={[`As at ${asAt}`, `As at ${asAtLast}`]}>
        {BALANCE_SHEET_FACE.map((l, i) => {
          if (l.kind === "heading") return <HeadingRow key={i} level={l.level}>{l.label}</HeadingRow>;
          if (l.kind === "total") return <FaceRow key={i} label={l.label} values={[f(headTotal(now.totals, l.heads)), f(headTotal(last.totals, l.heads))]} strong grand={l.grand} />;
          const values = [headTotal(now.totals, [l.head]), headTotal(last.totals, [l.head])];
          if (l.optional && values.every((v) => v.isZero())) return null;
          return (
            <React.Fragment key={i}>
              <FaceRow label={`${l.mark} ${HEADS[l.head]}`} note={numbers.get(l.head)} values={values.map(f)} indent={1} />
              {l.head === "TRADE_PAYABLES" && (
                <>
                  <FaceRow label="(A) Dues of micro and small enterprises" values={[f(msme(now)), f(msme(last))]} indent={2} muted />
                  <FaceRow label="(B) Dues of others" values={[f(others(now)), f(others(last))]} indent={2} muted />
                </>
              )}
            </React.Fragment>
          );
        })}
      </Statement>

      <Statement title="Statement of profit and loss" columns={[`${formatDate(now.from)} to ${asAt}`, `${formatDate(last.from)} to ${asAtLast}`]} newPage>
        {PROFIT_FACE.map((l, i) => {
          if (l.heading) return <HeadingRow key={i} level={0}>{l.label}</HeadingRow>;
          const values = l.step ? [now.steps[l.step], last.steps[l.step]] : [headTotal(now.totals, [l.head!]), headTotal(last.totals, [l.head!])];
          if (l.optional && values.every((v) => v.isZero())) return null;
          return <FaceRow key={i} label={l.label} note={l.head ? numbers.get(l.head) : undefined} values={values.map(f)} indent={l.level} strong={l.strong} grand={l.step === "profit"} />;
        })}
        <FaceRow label="XVI. Earnings per equity share, basic and diluted (₹)" values={eps.map((e) => (e === null ? "–" : figure(new Decimal(e), "rupees")))} />
      </Statement>
      {data.shareCount === null && canMap && (
        <p className="px-5 pb-4 text-xs text-muted-foreground print:hidden">
          For the earnings per share, enter the number of equity shares under <Link href={`${base}/headings`} className="font-medium text-primary hover:underline">Change headings</Link>.
        </p>
      )}

      <section className="border-t print:break-before-page">
        <h3 className="px-5 pt-6 text-center text-base font-semibold">Notes to the statements</h3>
        {noteLines.length === 0 && <p className="px-5 py-6 text-center text-sm text-muted-foreground">Nothing is posted in either year yet.</p>}
        {noteLines.map(({ head, no, lines }) => (
          <Statement key={head} id={`note-${no}`} title={`${no}. ${HEADS[head]}`} left columns={[asAt, asAtLast]} noNote>
            {foldParties(lines).map((x) => (
              <FaceRow key={`${x.key}|${x.name}`} noNote label={x.ledger ? <Link href={`/w/${ws.id}/accounts/${x.key}?from=${now.from}&to=${now.to}`} className="hover:text-primary hover:underline">{x.name}</Link> : x.name} values={[f(x.now), f(x.before)]} indent={1} />
            ))}
            <FaceRow noNote label="Total" values={[f(headTotal(now.totals, [head])), f(headTotal(last.totals, [head]))]} strong />
          </Statement>
        ))}
      </section>

      {(now.receivables.length > 0 || last.receivables.length > 0) && <Ageing title="Trade receivables ageing" ages={RECEIVABLE_AGES} years={[{ day: asAt, rows: now.receivables }, { day: asAtLast, rows: last.receivables }]} f={f} />}
      {(now.payables.length > 0 || last.payables.length > 0) && <Ageing title="Trade payables ageing" ages={PAYABLE_AGES} years={[{ day: asAt, rows: now.payables }, { day: asAtLast, rows: last.payables }]} f={f} />}

      <div className="space-y-1 border-t px-5 py-4 text-xs text-muted-foreground">
        <p>Ages run from the day a bill was due, or from its own date when it has no due date. &quot;On account&quot; is the part of the balance that no open bill explains. Disputed and unbilled amounts aren&apos;t marked in the books, so everything is shown as undisputed and billed.</p>
        <p>Instalments of long-term loans due within a year belong under short-term borrowings: move that part to a ledger of its own and put it under that heading.</p>
        <p>Your accountant still has to add the other disclosures: accounting policies, shareholders and promoters, the year&apos;s movement in fixed assets, ratios, related parties and contingent liabilities.</p>
      </div>
    </ReportFrame>
  );
}

type Both = { key: string; name: string; ledger?: boolean; party?: Party; now: Decimal; before: Decimal };
/** The lines of a note in either year, side by side. */
function bothYears(now: NoteLine[] = [], before: NoteLine[] = []): Both[] {
  const zero = new Decimal(0);
  const id = (l: NoteLine) => `${l.key}|${l.name}`;
  const old = new Map(before.map((l) => [id(l), l]));
  const seen = new Set(now.map(id));
  return [...now.map((l) => ({ ...l, now: l.amount, before: old.get(id(l))?.amount ?? zero })), ...before.filter((l) => !seen.has(id(l))).map((l) => ({ ...l, now: zero, before: l.amount }))];
}

function ageingCsv(title: string, ages: readonly string[], rows: AgeingRow[], day: string, n: (v: Decimal) => string): CsvRows {
  return rows.length ? [[`${title}, ${day}`, ...ages, "On account", "Total"], ...rows.map((r) => [r.label, ...r.ages.map(n), n(r.loose), n(r.total)]), []] : [];
}

function Choices({ label, items }: { label: string; items: { key: string; text: string; to: string; on: boolean }[] }) {
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-2">
      <span className="w-20 shrink-0 text-sm text-muted-foreground">{label}</span>
      {items.map((i) => (
        <Link key={i.key} href={i.to} scroll={false} aria-current={i.on ? "page" : undefined} className={cn("rounded-full border px-3 py-1 text-xs font-medium transition-colors", i.on ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground")}>
          {i.text}
        </Link>
      ))}
    </nav>
  );
}

function Statement({ title, columns, children, id, left, newPage, noNote }: { title: string; columns: string[]; children: React.ReactNode; id?: string; left?: boolean; newPage?: boolean; noNote?: boolean }) {
  return (
    <section id={id} className={cn("scroll-mt-20", !left && "border-b last:border-b-0", newPage && "print:break-before-page", left && "print-avoid-break")}>
      <h3 className={cn("px-5 pb-2 pt-5 font-semibold", left ? "text-sm" : "text-center text-base")}>{title}</h3>
      <div className="relative overflow-x-auto scrollbar-thin">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-y bg-muted/40 text-xs font-semibold text-muted-foreground">
              <th scope="col" className="px-5 py-2 text-left">Particulars</th>
              {!noNote && <th scope="col" className="w-14 px-2 py-2 text-center">Note</th>}
              {columns.map((c) => (
                <th key={c} scope="col" className="w-[130px] px-5 py-2 text-right sm:w-[170px]">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  );
}

function HeadingRow({ children, level }: { children: React.ReactNode; level: 0 | 1 }) {
  return (
    <tr>
      <th scope="rowgroup" colSpan={4} className={cn("px-5 pb-1 text-left font-semibold", level === 0 ? "pt-5" : "pt-3 text-muted-foreground")}>
        {children}
      </th>
    </tr>
  );
}

function FaceRow({ label, note, values, indent = 0, strong, grand, muted, noNote }: { label: React.ReactNode; note?: number; values: string[]; indent?: number; strong?: boolean; grand?: boolean; muted?: boolean; noNote?: boolean }) {
  const line = strong ? "border-t" : "";
  return (
    <tr className={cn(strong && "font-semibold", grand && "bg-muted/50", muted && "text-muted-foreground")}>
      <td className={cn("py-1.5 pr-3", line, indent === 0 ? "pl-5" : indent === 1 ? "pl-9" : "pl-14")}>{label}</td>
      {!noNote && (
        <td className={cn("px-2 py-1.5 text-center text-xs", line)}>
          {note && (
            <a href={`#note-${note}`} className="text-primary hover:underline">
              {note}
            </a>
          )}
        </td>
      )}
      {values.map((v, i) => (
        <td key={i} className={cn("tabular whitespace-nowrap px-5 py-1.5 text-right", line)}>
          {v}
        </td>
      ))}
    </tr>
  );
}

function Ageing({ title, ages, years, f }: { title: string; ages: readonly string[]; years: { day: string; rows: AgeingRow[] }[]; f: (v: Decimal) => string }) {
  return (
    <section className="border-t">
      <h3 className="px-5 pb-2 pt-5 text-sm font-semibold">{title}</h3>
      {years.filter((y) => y.rows.length > 0).map((y) => (
        <div key={y.day} className="relative overflow-x-auto pb-4 scrollbar-thin print-avoid-break">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-y bg-muted/40 text-xs font-semibold text-muted-foreground">
                <th scope="col" className="px-5 py-2 text-left">As at {y.day}</th>
                {[...ages, "On account", "Total"].map((a) => (
                  <th key={a} scope="col" className="px-3 py-2 text-right last:pr-5">
                    {a}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {y.rows.map((r) => (
                <tr key={r.label}>
                  <td className="py-1.5 pl-5 pr-3">{r.label}</td>
                  {[...r.ages, r.loose, r.total].map((v, i) => (
                    <td key={i} className={cn("tabular whitespace-nowrap px-3 py-1.5 text-right last:pr-5", i === r.ages.length + 1 && "font-semibold")}>
                      {f(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
