/**
 * GSTR-3B as a file for the GST portal's "Prepare offline" upload: tables 3.1, 3.2, 4, 5 and 5.1, the ones the
 * portal's own offline utility fills. Payment (table 6) and the late fee are worked out on the portal.
 *
 * The portal fills 3.1(a) to (c) and 3.2 itself from GSTR-1, so the file can also leave those out.
 */
import { prisma } from "@/lib/db";
import { parseISODate, todayInTimeZone } from "@/lib/dates";
import { badRequest } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import type { Gstr1Snapshot } from "./gstr1-amend";
import { states } from "./gst-india";
import { draftReturn, type ReturnDraft, type ReturnInput } from "./gst-payments";
import { gstr1Output, gstr1Report, itcBetween, untaxedInward } from "./gst-register";
import { HEADS, headsOf, periodBounds, periodLabel, periodMonths, QUARTER_RE, type Heads } from "./gst-setoff";
import type { Gstr1, Table4 } from "./gstr1";
import type { ServiceCtx } from "./transactions";

type H = Heads<string>;
/** Inter-state sales to unregistered buyers in one state (table 3.2). */
export type InterRow = { place: string; taxable: string; igst: string };

export type Gstr3bFigures = {
  gstin: string;
  /** "2026-11", or "2026-Q3" for a quarterly return. */
  period: string;
  /** 3.1(a) taxable, (b) zero-rated, (c) nil and exempt, (d) reverse charge. */
  taxed: H & { taxable: string };
  zeroRated: { taxable: string; igst: string };
  exempt: string;
  reverseCharge: H & { taxable: string };
  unregistered: InterRow[];
  table4: Table4;
  /** Table 5: exempt, nil-rated and composition purchases. */
  inward: { inter: string; intra: string };
  interest: H;
};

const num = (v: string | Decimal) => Number(money2(v));
const amounts = (h: H) => ({ iamt: num(h.igst), camt: num(h.cgst), samt: num(h.sgst), csamt: num(h.cess) });
/** Reversals, purchases and interest can't be below zero in the file. */
const floor0 = (v: string) => (dec(v).lt(0) ? "0" : v);
const floorHeads = (h: H): H => ({ igst: floor0(h.igst), cgst: floor0(h.cgst), sgst: floor0(h.sgst), cess: floor0(h.cess) });
const ZERO: H = { igst: "0", cgst: "0", sgst: "0", cess: "0" };

/** The month the portal files the return under: a quarter goes by its last month. "2026-Q3" → "122026". */
export function portalPeriod(period: string) {
  const last = periodMonths(period).at(-1)!;
  return last.slice(5, 7) + last.slice(0, 4);
}

/** The return in the portal's layout. `own`: without the tables the portal fills from GSTR-1. */
export function gstr3bJson(f: Gstr3bFigures, { own = false } = {}) {
  const t = f.table4;
  const owedOnPurchases = { txval: num(f.reverseCharge.taxable), ...amounts(f.reverseCharge) };
  return {
    gstin: f.gstin,
    ret_period: portalPeriod(f.period),
    ...(own
      ? { sup_details: { isup_rev: owedOnPurchases } }
      : {
          sup_details: {
            osup_det: { txval: num(f.taxed.taxable), ...amounts(f.taxed) },
            osup_zero: { txval: num(f.zeroRated.taxable), iamt: num(f.zeroRated.igst), csamt: 0 },
            osup_nil_exmp: { txval: num(f.exempt) },
            isup_rev: owedOnPurchases,
            osup_nongst: { txval: 0 },
          },
          inter_sup: { unreg_details: f.unregistered.map((r) => ({ pos: r.place, txval: num(r.taxable), iamt: num(r.igst) })), comp_details: [], uin_details: [] },
        }),
    itc_elg: {
      itc_avl: [
        { ty: "IMPG", ...amounts(t.a1) },
        { ty: "IMPS", ...amounts(t.a2) },
        { ty: "ISRC", ...amounts(t.a3) },
        { ty: "ISD", ...amounts(ZERO) },
        { ty: "OTH", ...amounts(t.a5) },
      ],
      itc_rev: [{ ty: "RUL", ...amounts(floorHeads(t.b1)) }, { ty: "OTH", ...amounts(floorHeads(t.b2)) }],
      itc_net: amounts(t.c),
      itc_inelg: [{ ty: "RUL", ...amounts(floorHeads(t.d1)) }, { ty: "OTH", ...amounts(ZERO) }],
    },
    inward_sup: {
      isup_details: [
        { ty: "GST", inter: num(floor0(f.inward.inter)), intra: num(floor0(f.inward.intra)) },
        { ty: "NONGST", inter: 0, intra: 0 },
      ],
    },
    intr_ltfee: { intr_details: amounts(floorHeads(f.interest)) },
  };
}

/** Table 3.2 from a month's GSTR-1: inter-state sales to unregistered buyers (tables 5 and 7), less credit notes on them. */
export function interStateUnregistered(home: string, months: { b2cl: { place: string; taxable: string; igst: string }[]; b2cs: { place: string; taxable: string; igst: string }[]; notes: { place: string; taxable: string; igst: string }[] }[]): InterRow[] {
  const by = new Map<string, { taxable: Decimal; igst: Decimal }>();
  for (const m of months) {
    for (const [rows, sign] of [[m.b2cl, 1], [m.b2cs, 1], [m.notes, -1]] as const) {
      for (const r of rows) {
        if (r.place === home || !Object.hasOwn(states, r.place)) continue;
        const row = by.get(r.place) ?? { taxable: dec(0), igst: dec(0) };
        by.set(r.place, { taxable: row.taxable.plus(dec(r.taxable).times(sign)), igst: row.igst.plus(dec(r.igst).times(sign)) });
      }
    }
  }
  return [...by].filter(([, r]) => !r.taxable.isZero() || !r.igst.isZero()).sort(([a], [b]) => a.localeCompare(b)).map(([place, r]) => ({ place, taxable: money2(r.taxable), igst: money2(r.igst) }));
}

const sectionsOf = (g: Pick<Gstr1, "b2cl" | "b2cs" | "cdnur">) => ({ b2cl: g.b2cl, b2cs: g.b2cs, notes: g.cdnur.filter((r) => r.urType === "B2CL") });
const sectionsFiled = (s: Gstr1Snapshot) => {
  const rows = (section: "b2cl" | "cdnur") => s.docs.filter((d) => d.section === section && (section === "b2cl" || d.urType === "B2CL")).flatMap((d) => d.rows.map((r) => ({ ...r, place: d.place })));
  return { b2cl: rows("b2cl"), b2cs: s.b2cs[s.month] ?? [], notes: rows("cdnur") };
};

export type Gstr3bFile = { figures: Gstr3bFigures; label: string; /** What to look at by hand on the portal. */ notes: string[] };

/** Everything the file needs for a period: as filed in GSTR-1 where it is, else from the books. `known`: the return, if it was just worked out. */
export async function gstr3bFile(ctx: ServiceCtx, input: ReturnInput, known?: ReturnDraft): Promise<Gstr3bFile> {
  const draft = known ?? (await draftReturn(ctx, input));
  const { registration: reg, period, figures: f, label } = draft;
  if (reg.composition) throw badRequest("This GSTIN is under the composition scheme: it doesn't file GSTR-3B.");
  if (QUARTER_RE.test(period) !== (reg.frequency === "QUARTERLY")) throw badRequest(draft.blocked ?? "Choose a period this GSTIN files for.");
  const { from, to } = periodBounds(period);
  if (to > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest(`${label} isn't over yet.`);

  const workspaceId = ctx.workspace.id, months = periodMonths(period), start = parseISODate(from), end = parseISODate(to), home = reg.gstin.slice(0, 2);
  const [filed, itc, inward] = await Promise.all([
    prisma.gstr1Filing.findMany({ where: { workspaceId, registrationId: reg.id, period: { in: months }, status: "FILED" }, select: { period: true, snapshot: true } }),
    itcBetween(workspaceId, reg.id, start, end),
    untaxedInward(workspaceId, reg.id, home, start, end),
  ]);
  const snapshots = new Map(filed.map((r) => [r.period, r.snapshot as unknown as Gstr1Snapshot]));
  let corrected = false;
  const parts = await Promise.all(months.map(async (m) => {
    const s = snapshots.get(m);
    if (s) {
      corrected ||= Object.keys(s.b2cs).length > 1 || s.amended.some((d) => d.section === "b2cl" || d.urType === "B2CL");
      return { out: (await gstr1Output(workspaceId, reg.id, m))!, sections: sectionsFiled(s) };
    }
    const r = await gstr1Report(workspaceId, reg.id, m);
    if (!r) throw badRequest("Choose one of your GST registrations.");
    corrected ||= Boolean(r.report.amend?.b2cla.length || r.report.amend?.b2csa.length || r.report.amend?.cdnura.some((x) => x.urType === "B2CL"));
    return { out: r.gstr3b, sections: sectionsOf(r.report) };
  }));

  const sum = (pick: (p: (typeof parts)[number]) => string) => money2(parts.reduce((s, p) => s.plus(dec(pick(p))), dec(0)));
  const output = headsOf(f.output), zeroIgst = dec(sum((p) => p.out.zeroRated.igst));
  const figures: Gstr3bFigures = {
    gstin: reg.gstin, period,
    taxed: { taxable: sum((p) => p.out.taxable), igst: money2(output.igst.minus(zeroIgst)), cgst: money2(output.cgst), sgst: money2(output.sgst), cess: money2(output.cess) },
    zeroRated: { taxable: sum((p) => p.out.zeroRated.taxable), igst: money2(zeroIgst) },
    exempt: sum((p) => p.out.nil),
    reverseCharge: { taxable: money2(itc.rcm?.taxable ?? 0), ...f.reverseCharge },
    unregistered: interStateUnregistered(home, parts.map((p) => p.sections)),
    table4: f.table4,
    inward: { inter: inward.inter, intra: inward.intra },
    interest: f.interest,
  };

  const rupees = (v: string) => `₹${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
  const notes: string[] = [];
  const unfiled = months.filter((m) => !snapshots.has(m));
  if (unfiled.length) notes.push(`GSTR-1 for ${unfiled.map(periodLabel).join(" and ")} isn't marked as filed here, so the sales are as they stand in the books now.`);
  if (corrected) notes.push("Corrections to earlier months' sales to unregistered buyers in other states aren't in table 3.2: check it against the portal.");
  if (dec(figures.exempt).gt(0)) notes.push("Sales at 0% are all in 3.1(c). Move any that are outside GST altogether, such as petrol or alcohol, to 3.1(e).");
  if (dec(inward.unknown).gt(0)) notes.push(`${rupees(inward.unknown)} of bills without GST came from suppliers with no GSTIN. Add the part that was for exempt goods or services to table 5.`);
  const in32 = figures.unregistered.reduce((s, r) => s.plus(dec(r.igst)), dec(0));
  if (in32.gt(dec(figures.taxed.igst))) notes.push("Table 3.2 comes to more IGST than 3.1(a), which the portal doesn't accept. Look for credit notes to registered customers larger than the period's sales to them.");
  if (HEADS.some((h) => dec(f.table4.b1[h]).lt(0) || dec(f.table4.b2[h]).lt(0))) notes.push("A credit reversal came out below zero and is 0 in the file: enter the difference as credit in 4A(5).");
  return { figures, label, notes };
}
