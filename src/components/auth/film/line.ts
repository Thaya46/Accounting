/**
 * The one line that runs through the sign-in film. In every scene it takes another
 * shape: a voice, a balance beam, a signature, a bank match, a GST sum, a profit chart.
 *
 * Units are "stage units": 0,0 is the middle of the stage, y grows downwards.
 * Everything here is plain arithmetic, so the shapes can be tested without a browser.
 */
export type Point = { x: number; y: number };

export const SCENE_SECONDS = 5.6;
export const SCENE_COUNT = 6;
/** How long one shape takes to become the next. */
export const MORPH_SECONDS = 1.1;

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const smooth = (v: number) => {
  const p = clamp(v);
  return p * p * p * (p * (p * 6 - 15) + 10);
};
const between = (t: number, from: number, to: number) => smooth((t - from) / (to - from));
const mix = (a: number, b: number, p: number) => a + (b - a) * p;

/* 1. Say it: a voice, loud while the sentence is spoken. */
function voice(x: number, t: number): number {
  const talking = mix(1, 0.12, between(t, 2.9, 3.8));
  const loud = 0.4 + 0.6 * Math.abs(Math.sin(t * 3.3) * Math.sin(t * 1.7 + 0.6));
  const near = Math.exp(-((x / 210) ** 2));
  const wave = Math.sin(x * 0.052 + t * 8) * 0.6 + Math.sin(x * 0.113 - t * 11) * 0.34 + Math.sin(x * 0.021 + t * 3.4) * 0.3;
  return near * loud * talking * 62 * wave;
}

/** 2. It balances: the beam's angle. It leans to the debit until the credit lands, then settles level. */
export const DEBIT_AT = 0.7;
export const CREDIT_AT = 1.9;
const LEAN = 0.17;
export function beamAngle(t: number): number {
  if (t < DEBIT_AT) return 0;
  if (t < CREDIT_AT) {
    const s = t - DEBIT_AT;
    return LEAN * (1 - Math.exp(-5 * s) * Math.cos(9 * s));
  }
  const s = t - CREDIT_AT;
  const from = LEAN * (1 - Math.exp(-5 * (CREDIT_AT - DEBIT_AT)) * Math.cos(9 * (CREDIT_AT - DEBIT_AT)));
  return from * Math.exp(-2 * s) * Math.cos(5.4 * s);
}
export function beamY(x: number, t: number, reach: number): number {
  const slope = Math.tan(beamAngle(t));
  if (Math.abs(x) <= reach) return -x * slope;
  return -Math.sign(x) * reach * slope * Math.exp(-(Math.abs(x) - reach) / 110);
}

/** 3. Someone signs it: the line writes a signature on its way through. */
export const SIGN_Y = 66;
const SIGN_HALF = 118;
function signature(x: number, t: number): Point {
  const v = (x + SIGN_HALF) / (2 * SIGN_HALF);
  if (v <= 0 || v >= 1) return { x, y: SIGN_Y };
  const pen = mix(-0.1, 1.15, clamp((t - 1) / 1.7));
  const written = smooth((pen - v) / 0.08);
  const turn = v * Math.PI * 2 * 6;
  // One tall first letter, a tall one near the end, small ones between, fading into the rule.
  const tall = 0.42 + 0.95 * Math.exp(-(((v - 0.1) / 0.085) ** 2)) + 0.6 * Math.exp(-(((v - 0.68) / 0.06) ** 2));
  const start = smooth(v / 0.05) * written;
  const height = 36 * tall * start * smooth((1 - v) / 0.16);
  // The loops open out before the pen lifts, so the last letters end in a wave.
  return { x: x + Math.sin(turn) * 17 * start * smooth((0.92 - v) / 0.4), y: SIGN_Y - ((1 - Math.cos(turn)) / 2) * height };
}

/** 4. The bank agrees: the line joins a row of the statement to the same entry in the books. */
export const BANK_ROWS = [-26, 26, 78];
export const BANK_PAIRS: [statement: number, books: number][] = [
  [0, 1],
  [1, 2],
  [2, 0],
];
export const MATCH_AT = [1.0, 2.1, 3.2];
function bank(x: number, t: number, edge: number): number {
  const at = (side: 0 | 1) => {
    let y = BANK_ROWS[BANK_PAIRS[0][side]];
    for (let k = 1; k < BANK_PAIRS.length; k++) y = mix(y, BANK_ROWS[BANK_PAIRS[k][side]], between(t, MATCH_AT[k] - 0.5, MATCH_AT[k]));
    return y;
  };
  const y = mix(at(0), at(1), smooth((x + 26) / 52));
  return mix(y, 0, smooth((Math.abs(x) - edge) / 160));
}

/** 5. GST adds itself up: output tax, less credit, is what is left to pay. */
export const GST = { output: 64800, credit: 41400, get pay() { return this.output - this.credit; } };
export const GST_BASE = 96;
export const GST_STEPS = { rise: 1.0, fall: 2.3 };
export const gstHeight = (amount: number) => (amount / GST.output) * 168;
function gst(x: number, t: number, left: number): number {
  const up = gstHeight(GST.output) * between(t, GST_STEPS.rise, GST_STEPS.rise + 0.7);
  const down = gstHeight(GST.credit) * between(t, GST_STEPS.fall, GST_STEPS.fall + 0.7);
  return GST_BASE - up * smooth((x - left) / 9 + 0.5) + down * smooth((x - left - 150) / 9 + 0.5);
}

/** 6. You see it all: a year of profit, with the site's modules along it. */
const YEAR = [14, 34, 26, 52, 46, 74, 68, 98, 92, 126, 142, 172];
export const CHART_HALF = 350;
export function chartY(x: number, t: number, half = CHART_HALF): number {
  const at = ((x + half) / (2 * half)) * (YEAR.length - 1);
  const i = Math.floor(clamp(at, 0, YEAR.length - 1.001));
  const v = at < 0 ? YEAR[0] * Math.exp(at * 0.9) : at > YEAR.length - 1 ? YEAR[YEAR.length - 1] + (at - YEAR.length + 1) * 9 : mix(YEAR[i], YEAR[i + 1], (1 - Math.cos((at - i) * Math.PI)) / 2);
  const grown = smooth((t - 0.1) / 1.1 - clamp(at / YEAR.length) * 0.35);
  return 92 - v * grown;
}

/** What changes with the room there is: on a phone the stage is narrower. */
export type Stage = { reach: number; bankEdge: number; gstLeft: number; chartHalf: number };
export const WIDE: Stage = { reach: 300, bankEdge: 330, gstLeft: -40, chartHalf: CHART_HALF };
export const NARROW: Stage = { reach: 190, bankEdge: 215, gstLeft: -190, chartHalf: 215 };

export function shape(scene: number, x: number, t: number, stage: Stage): Point {
  switch (((scene % SCENE_COUNT) + SCENE_COUNT) % SCENE_COUNT) {
    case 0:
      return { x, y: voice(x, t) };
    case 1:
      return { x, y: beamY(x, t, stage.reach) };
    case 2:
      return signature(x, t);
    case 3:
      return { x, y: bank(x, t, stage.bankEdge) };
    case 4:
      return { x, y: gst(x, t, stage.gstLeft) };
    default:
      return { x, y: chartY(x, t, stage.chartHalf) };
  }
}

/** Where the points sit along x: close together on the stage, far apart outside it. */
export function spread(left: number, right: number, count: number): number[] {
  const edge = 380;
  const l = Math.min(left, -edge - 1);
  const r = Math.max(right, edge + 1);
  const outer = Math.round(count * 0.12);
  const inner = count - outer * 2;
  const out: number[] = [];
  for (let i = 0; i < outer; i++) out.push(mix(l, -edge, i / outer));
  for (let i = 0; i < inner; i++) out.push(mix(-edge, edge, i / (inner - 1)));
  for (let i = 1; i <= outer; i++) out.push(mix(edge, r, i / outer));
  return out;
}

/**
 * The line at a moment of the film. A new shape takes over from left to right, the way
 * a line is drawn, so the old scene flows into the new one instead of jumping.
 */
export function line(xs: number[], scene: number, t: number, stage: Stage): Point[] {
  const first = xs[0];
  const length = xs[xs.length - 1] - first;
  const p = t / MORPH_SECONDS;
  return xs.map((x) => {
    const now = shape(scene, x, t, stage);
    if (p >= 1) return now;
    const taken = smooth(p * 1.6 - ((x - first) / length) * 0.6);
    if (taken >= 1) return now;
    const before = shape(scene - 1, x, SCENE_SECONDS + t, stage);
    return { x: mix(before.x, now.x, taken), y: mix(before.y, now.y, taken) };
  });
}

/** An SVG path through the points, with the corners rounded off. */
export function toPath(points: Point[]): string {
  const f = (v: number) => v.toFixed(1);
  let d = `M${f(points[0].x)} ${f(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    d += `Q${f(a.x)} ${f(a.y)} ${f((a.x + b.x) / 2)} ${f((a.y + b.y) / 2)}`;
  }
  const last = points[points.length - 1];
  return `${d}L${f(last.x)} ${f(last.y)}`;
}
