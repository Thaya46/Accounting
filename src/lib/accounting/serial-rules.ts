/** Serial numbers: the pure rules (no database), shared by the service and its tests. */
import type { Movement } from "./stock-valuation";

/**
 * Units move in the order they were entered within a day (opening stock first), not in the costing order,
 * which puts receipts before issues: a unit sold and returned the same day must go out before it comes back.
 */
export const serialTime = (a: Movement, b: Movement) => a.date.localeCompare(b.date) || a.order - b.order;

/** One serial number: letters, digits and - / . _ , up to 40 characters. */
export const SERIAL_RE = /^[A-Z0-9][A-Z0-9\-/._]{0,39}$/;
export const MAX_SERIALS = 500;

/** "A1, a2\nA3" → ["A1", "A2", "A3"]: split on commas, semicolons, spaces or new lines; upper case. */
export function parseSerials(raw: string | string[] | null | undefined): string[] {
  const text = Array.isArray(raw) ? raw.join("\n") : raw ?? "";
  return text.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
}

export type SerialPlace = { godownId: string | null; date: string };

/** Where each number of an item is after its movements (godown null: not in stock), and when it last moved. */
export function serialPlaces(movements: Movement[]): Map<string, SerialPlace> {
  const places = new Map<string, SerialPlace>();
  for (const m of [...movements].filter((x) => x.serials?.length).sort(serialTime)) {
    for (const s of m.serials!) places.set(s, { godownId: m.qty.gt(0) ? m.godownId : null, date: m.date });
  }
  return places;
}

/**
 * Replays an item's movements and returns the first that doesn't fit: a number coming in that is already in stock,
 * or going out of a godown that doesn't hold it. Null when they all fit.
 */
export function serialConflict(movements: Movement[]): { serial: string; movement: Movement; problem: "IN_STOCK" | "NOT_HERE" } | null {
  const at = new Map<string, string | null>();
  for (const m of [...movements].filter((x) => x.serials?.length).sort(serialTime)) {
    for (const s of m.serials!) {
      const where = at.get(s) ?? null;
      if (m.qty.gt(0)) {
        if (where) return { serial: s, movement: m, problem: "IN_STOCK" };
        at.set(s, m.godownId);
      } else {
        if (where !== m.godownId) return { serial: s, movement: m, problem: "NOT_HERE" };
        at.set(s, null);
      }
    }
  }
  return null;
}

