import * as React from "react";
import { BarChart3, Boxes, Building2, Check, CheckCheck, FileSpreadsheet, Landmark, Mic, ReceiptText, ScanBarcode, Sparkles, WalletCards, type LucideIcon } from "lucide-react";
import { BANK_PAIRS, chartY, CHART_HALF, CREDIT_AT, DEBIT_AT, GST, MATCH_AT, NARROW, SCENE_COUNT, SCENE_SECONDS } from "./line";

/** Films use made-up businesses and amounts. The sums are real: they add up. */
const rupees = (n: number, decimals = 0) => "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

export const CHAPTERS = [
  { name: "Voice entry", title: "Say it.", text: "Speak or type one plain sentence, in English, Hindi or Tamil." },
  { name: "Double entry", title: "It balances.", text: "BIZACC writes the voucher. Debit and credit always match." },
  { name: "Approvals", title: "Someone signs it.", text: "Big entries wait for approval, and each one keeps the names behind it." },
  { name: "Bank matching", title: "The bank agrees.", text: "Load your bank statement and match it against your books." },
  { name: "GST returns", title: "GST adds itself up.", text: "Invoices and bills fill your returns, ready for you to check and file." },
  { name: "Reports", title: "You see it all.", text: "Sales, stock, salaries and profit, all from the same entries." },
];

/** Delay of an entrance, in seconds from the start of the scene. */
const at = (seconds: number, more?: React.CSSProperties) => ({ "--d": `${seconds}s`, ...more }) as React.CSSProperties;
const box = (left: number, top: number, width?: number) => ({ left, top, width }) as React.CSSProperties;

const SPOKEN: { word: string; tone?: string }[] = [
  { word: "Spent" },
  { word: "₹2,500", tone: "amber" },
  { word: "on" },
  { word: "office", tone: "blue" },
  { word: "electricity", tone: "blue" },
  { word: "from" },
  { word: "Primary", tone: "teal" },
  { word: "Bank", tone: "teal" },
];

function SayIt() {
  return (
    <>
      <span className="fm-abs fm-far fm-mic fm-pop" style={at(0, box(-318, -30))}>
        <Mic />
      </span>
      <p className="fm-abs fm-center fm-spoken">
        {SPOKEN.map(({ word, tone }, i) => (
          <React.Fragment key={i}>
            <span className="fm-word fm-rise" data-tone={tone} style={at(0.35 + i * 0.3)}>
              {word}
            </span>{" "}
          </React.Fragment>
        ))}
      </p>
      <div className="fm-abs fm-center fm-chips fm-parts">
        {[
          ["Amount", "₹2,500", "amber"],
          ["Category", "Electricity", "blue"],
          ["Paid from", "Primary Bank", "teal"],
        ].map(([label, value, tone], i) => (
          <span key={label} className="fm-chip fm-rise" data-tone={tone} style={at(3 + i * 0.22)}>
            <small>{label}</small>
            {value}
          </span>
        ))}
      </div>
    </>
  );
}

function Pan({ side, account, land, ref }: { side: string; account: string; land: number; ref: React.Ref<HTMLDivElement> }) {
  return (
    <div className="fm-abs fm-pan" ref={ref}>
      <div className="fm-pan-in fm-land" style={at(land - 0.4)}>
        <i className="fm-string" />
        <div className="fm-panel">
          <small>{side}</small>
          <p>{account}</p>
          <b>{rupees(2500, 2)}</b>
        </div>
      </div>
    </div>
  );
}

function Balances({ pans }: { pans: SceneRefs }) {
  return (
    <>
      <p className="fm-abs fm-center fm-label fm-rise" style={at(0.2)}>
        Payment voucher TXN-0142
      </p>
      <div className="fm-abs fm-center fm-balanced">
        <span className="fm-pill fm-pop" data-tone="green" style={at(CREDIT_AT + 1.5)}>
          <Check /> Balanced
        </span>
      </div>
      <svg className="fm-abs fm-far fm-fade" style={at(0.1, box(-30, 5, 60))} viewBox="0 0 60 150" aria-hidden>
        <path d="M30 2 44 26H16Z" fill="currentColor" opacity=".9" />
        <path d="M30 26V138M8 138H52" stroke="currentColor" strokeWidth="2" opacity=".4" fill="none" />
      </svg>
      <Pan side="Debit" account="Office electricity" land={DEBIT_AT} ref={pans.debit} />
      <Pan side="Credit" account="Primary Bank" land={CREDIT_AT} ref={pans.credit} />
    </>
  );
}

function Signed() {
  return (
    <>
      <div className="fm-abs fm-sheet fm-voucher fm-under fm-fade" style={at(0)} />
      <div className="fm-abs fm-sheet fm-voucher fm-rise" style={at(0.1)}>
        <header>
          <span>Supplier payment</span>
          <span>TXN-0147</span>
        </header>
        <p>Kaveri Packaging</p>
        <b>{rupees(84000, 2)}</b>
        <footer>Approved by Meera</footer>
      </div>
      <span className="fm-abs fm-stamp" style={at(3.1, box(34, -36))}>
        Approved
      </span>
      <ol className="fm-abs fm-far fm-trail" style={box(210, -138, 180)}>
        {[
          ["Arun", "entered it", "10:02"],
          ["Meera", "approved it", "10:40"],
          ["Dev", "approved it", "11:15"],
        ].map(([who, did, when], i) => (
          <li key={who} className="fm-rise" style={at([0.6, 2.7, 3.6][i])}>
            <time>{when}</time>
            <strong>{who}</strong> {did}
          </li>
        ))}
      </ol>
    </>
  );
}

const STATEMENT: [string, string, string][] = [
  ["26 Dec · NEFT", "KAVERI PACK", "− ₹9,440"],
  ["27 Dec · UPI", "ASHA STORES", "+ ₹23,600"],
  ["28 Dec · UPI", "ELECTRICITY", "− ₹2,500"],
];
const BOOKS: [string, string, string][] = [
  ["TXN-0142", "Office electricity", "₹2,500"],
  ["TXN-0139", "Kaveri Packaging", "₹9,440"],
  ["TXN-0141", "Asha Stores", "₹23,600"],
];

function Matched() {
  return (
    <>
      {[STATEMENT, BOOKS].map((rows, side) => (
        <div key={side} className="fm-abs fm-table fm-rise" data-side={side ? "books" : "bank"} style={at(0.1 + side * 0.15, { top: -122 })}>
          <header>{side ? "Your books" : "Bank statement"}</header>
          {rows.map(([when, what, amount], r) => (
            <div key={what} className="fm-row" style={at(MATCH_AT[BANK_PAIRS.findIndex((p) => p[side] === r)])}>
              <span>
                {what}
                <small>{when}</small>
              </span>
              <b>{amount}</b>
            </div>
          ))}
        </div>
      ))}
      <div className="fm-abs fm-center fm-matched">
        <span className="fm-pill fm-pop" data-tone="green" style={at(MATCH_AT[2] + 0.6)}>
          <Check /> 3 of 3 matched
        </span>
      </div>
    </>
  );
}

function GstAdds() {
  return (
    <>
      <div className="fm-abs fm-far fm-sheet fm-invoice fm-under fm-fade" style={at(0, box(-322, -150, 232))} />
      <div className="fm-abs fm-far fm-sheet fm-invoice fm-rise" style={at(0.1, box(-322, -150, 232))}>
        <header>
          <span>Tax invoice</span>
          <span>26-27/0318</span>
        </header>
        <dl>
          <dt>Packing boxes</dt>
          <dd>{rupees(20000)}</dd>
          <dt>CGST 9%</dt>
          <dd>{rupees(1800)}</dd>
          <dt>SGST 9%</dt>
          <dd>{rupees(1800)}</dd>
          <dt>Total</dt>
          <dd>{rupees(23600)}</dd>
        </dl>
      </div>
      <div className="fm-abs fm-gst">
        <p className="fm-rise" style={at(1.5, box(4, -128, 146))}>
          <small>Output tax</small>
          {rupees(GST.output)}
        </p>
        <p className="fm-rise" style={at(2.7, box(166, -74, 180))}>
          <small>Less input credit</small>− {rupees(GST.credit)}
        </p>
        <p className="fm-rise fm-pay" style={at(3.3, box(166, 42, 200))}>
          <small>Left to pay</small>
          {rupees(GST.pay)}
        </p>
      </div>
      <div className="fm-abs fm-far fm-chips fm-forms" style={{ top: 124, left: -40, width: 400 }}>
        {["GSTR-1", "GSTR-3B", "GSTR-2B", "E-invoice", "E-way bill"].map((f, i) => (
          <span key={f} className="fm-form fm-rise" style={at(3.5 + i * 0.14)}>
            {f}
          </span>
        ))}
      </div>
    </>
  );
}

/** The site's own modules, in the colours their menu sections have. */
const MODULES: { name: string; icon: LucideIcon; tone: string }[] = [
  { name: "Voice", icon: Sparkles, tone: "amber" },
  { name: "Point of sale", icon: ScanBarcode, tone: "amber" },
  { name: "Invoices", icon: ReceiptText, tone: "violet" },
  { name: "Stock", icon: Boxes, tone: "violet" },
  { name: "Bank", icon: Building2, tone: "teal" },
  { name: "Approvals", icon: CheckCheck, tone: "teal" },
  { name: "TDS", icon: Landmark, tone: "violet" },
  { name: "GST", icon: FileSpreadsheet, tone: "orange" },
  { name: "Payroll", icon: WalletCards, tone: "pink" },
  { name: "Reports", icon: BarChart3, tone: "blue" },
];

function SeeItAll() {
  return (
    <>
      <dl className="fm-abs fm-totals">
        {[
          ["Income", 1840000],
          ["Expenses", 1265000],
          ["Profit", 575000],
        ].map(([label, amount], i) => (
          <div key={label} className="fm-rise" data-last={i === 2 || undefined} style={at(0.5 + i * 0.25)}>
            <dt>{label}</dt>
            <dd>{rupees(Number(amount))}</dd>
          </div>
        ))}
      </dl>
      {MODULES.map(({ name, icon: Icon, tone }, i) => {
        const month = i + 1;
        const x = (month / 11) * 2 - 1;
        const place = { "--x": `${(x * CHART_HALF).toFixed(1)}px`, "--y": `${chartY(x * CHART_HALF, 9).toFixed(1)}px`, "--nx": `${(x * NARROW.chartHalf).toFixed(1)}px`, "--ny": `${chartY(x * NARROW.chartHalf, 9, NARROW.chartHalf).toFixed(1)}px` } as React.CSSProperties;
        return (
          <span key={name} className="fm-abs fm-module" data-odd={i % 2 || undefined} style={place}>
            <span className="fm-pop" data-tone={tone} style={at(1.3 + i * 0.16)}>
              <Icon />
              <em>{name}</em>
            </span>
          </span>
        );
      })}
    </>
  );
}

export type SceneRefs = { debit: React.Ref<HTMLDivElement>; credit: React.Ref<HTMLDivElement> };

/** `runs` holds how often each scene was started again while it was on; a new number replays its entrances. */
export const Scenes = React.memo(function Scenes({ scene, runs, pans }: { scene: number; runs: readonly number[]; pans: SceneRefs }) {
  return [<SayIt key="s" />, <Balances key="b" pans={pans} />, <Signed key="a" />, <Matched key="m" />, <GstAdds key="g" />, <SeeItAll key="r" />].map((content, i) => (
    <div key={`${i}-${runs[i]}`} className="fm-scene" data-on={i === scene || undefined} data-past={(i + 1) % SCENE_COUNT === scene || undefined} style={{ "--len": `${SCENE_SECONDS}s` } as React.CSSProperties}>
      {content}
    </div>
  ));
});
