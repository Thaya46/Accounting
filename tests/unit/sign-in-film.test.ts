import { describe, expect, it } from "vitest";
import {
  BANK_PAIRS,
  BANK_ROWS,
  beamAngle,
  beamY,
  chartY,
  CREDIT_AT,
  DEBIT_AT,
  GST,
  GST_BASE,
  gstHeight,
  line,
  NARROW,
  SCENE_COUNT,
  SCENE_SECONDS,
  shape,
  spread,
  toPath,
  WIDE,
} from "@/components/auth/film/line";

const xs = spread(-900, 1100, 340);

describe("the line in the sign-in film", () => {
  it("leans to the debit, then balances when the credit lands", () => {
    expect(beamAngle(0)).toBe(0);
    const leaning = beamAngle((DEBIT_AT + CREDIT_AT) / 2);
    expect(leaning).toBeGreaterThan(0.1);
    // Left of the middle is the debit side; y grows downwards.
    expect(beamY(-190, CREDIT_AT - 0.1, 300)).toBeGreaterThan(beamY(190, CREDIT_AT - 0.1, 300));
    expect(Math.abs(beamY(-190, SCENE_SECONDS, 300))).toBeLessThan(0.5);
  });

  it("matches each bank row to one row of the books, and ends on the last pair", () => {
    expect(BANK_PAIRS.map((p) => p[0]).sort()).toEqual([0, 1, 2]);
    expect(BANK_PAIRS.map((p) => p[1]).sort()).toEqual([0, 1, 2]);
    expect(shape(3, -200, 5, WIDE).y).toBeCloseTo(BANK_ROWS[2]);
    expect(shape(3, 200, 5, WIDE).y).toBeCloseTo(BANK_ROWS[0]);
  });

  it("draws GST to scale: output tax less credit is what is left to pay", () => {
    expect(GST.pay).toBe(23400);
    expect(shape(4, WIDE.gstLeft + 75, 5, WIDE).y).toBeCloseTo(GST_BASE - gstHeight(GST.output));
    expect(shape(4, WIDE.gstLeft + 260, 5, WIDE).y).toBeCloseTo(GST_BASE - gstHeight(GST.pay));
  });

  it("ends the year higher than it began", () => {
    expect(chartY(350, SCENE_SECONDS)).toBeLessThan(chartY(-350, SCENE_SECONDS) - 100);
  });

  it("puts the points in order, across the whole screen", () => {
    expect(xs).toHaveLength(340);
    expect(xs[0]).toBe(-900);
    expect(xs[xs.length - 1]).toBe(1100);
    expect(xs.every((x, i) => i === 0 || x > xs[i - 1])).toBe(true);
  });

  it.each([
    ["wide", WIDE],
    ["narrow", NARROW],
  ])("never jumps, within a scene or from one to the next (%s)", (_, stage) => {
    let before = line(xs, SCENE_COUNT - 1, SCENE_SECONDS, stage);
    for (let scene = 0; scene < SCENE_COUNT; scene++) {
      for (let t = 0; t <= SCENE_SECONDS + 1e-9; t += 1 / 60) {
        const now = line(xs, scene, t, stage);
        const moved = Math.max(...now.map((p, i) => Math.hypot(p.x - before[i].x, p.y - before[i].y)));
        expect(moved, `scene ${scene} at ${t.toFixed(2)} s`).toBeLessThan(18);
        before = now;
      }
    }
  });

  it("gives the browser a path it can draw", () => {
    const d = toPath(line(xs, 2, 3, WIDE));
    expect(d).toMatch(/^M-?[\d.]+ -?[\d.]+(Q(-?[\d.]+ ?){4})+L-?[\d.]+ -?[\d.]+$/);
    expect(d).not.toContain("NaN");
  });
});
