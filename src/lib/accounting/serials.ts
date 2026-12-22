/**
 * Serial-numbered items: every unit has its own number (an IMEI, a chassis or product serial).
 *
 * Every line that moves such an item lists the numbers of the units it moves, one per unit.
 * A number coming in must not already be in stock; a number going out must be in that godown
 * on that date, and must not have moved since (so a backdated entry can't contradict a later one).
 * Where a number is, and its history, come from the same movements as stock quantities.
 */
import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { badRequest, conflict } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { Decimal } from "@/lib/money";
import { loadMovements } from "./stock";
import { MAX_SERIALS, SERIAL_RE, parseSerials, serialPlaces, serialTime, type SerialPlace } from "./serial-rules";

export { MAX_SERIALS, SERIAL_RE, parseSerials, serialConflict, serialPlaces, type SerialPlace } from "./serial-rules";

export type SerialNeed = {
  itemId: string;
  godownId: string;
  /** In the item's own units, positive. */
  qty: Decimal;
  inward: boolean;
  serials: string | string[];
  /** Transfers: the line coming in takes the same numbers as the line going out (at this index). */
  sameAs?: number;
};

/**
 * Checks and tidies the serial numbers of each line (an empty list for items not kept by serial number).
 * `label(i)` names line i in messages ("Line 2").
 */
export async function checkSerials(
  tx: Tx,
  workspaceId: string,
  date: string,
  needs: (SerialNeed | null)[],
  /** formatOnly: check the count and the numbers only (opening stock, checked as a whole afterwards). */
  opts: { label?: (i: number) => string; formatOnly?: boolean } = {},
): Promise<string[][]> {
  const label = opts.label ?? ((i: number) => `Line ${i + 1}`);
  const itemIds = [...new Set(needs.filter(Boolean).map((n) => n!.itemId))];
  if (!itemIds.length) return needs.map(() => []);
  // One document at a time per item, so two can't take the same unit.
  const items = await tx.$queryRaw<{ id: string; name: string; unit: string; serialNumbers: boolean }[]>`
    SELECT id, name, unit, "serialNumbers" FROM stock_items WHERE "workspaceId" = ${workspaceId} AND id IN (${Prisma.join(itemIds)}) ORDER BY id FOR UPDATE`;
  const itemById = new Map(items.filter((i) => i.serialNumbers).map((i) => [i.id, i]));
  const godowns = new Map((await tx.godown.findMany({ where: { workspaceId }, select: { id: true, name: true } })).map((g) => [g.id, g.name]));
  const placesOf = new Map<string, Map<string, SerialPlace>>();
  const places = async (itemId: string) => {
    if (!placesOf.has(itemId)) placesOf.set(itemId, serialPlaces(await loadMovements(tx, workspaceId, { to: "9999-12-31", itemId })));
    return placesOf.get(itemId)!;
  };
  /** Numbers this document already moved, per item and direction, to catch the same unit twice. */
  const used = new Map<string, number>();

  const result: string[][] = [];
  for (const [i, need] of needs.entries()) {
    const item = need ? itemById.get(need.itemId) : undefined;
    if (!need || !item) {
      // Numbers given for an item that isn't kept by serial number are ignored.
      result.push([]);
      continue;
    }
    if (need.sameAs !== undefined) {
      result.push(result[need.sameAs] ?? []);
      continue;
    }
    const serials = parseSerials(need.serials);
    if (!need.qty.isInteger()) throw badRequest(`${label(i)}: ${item.name} is kept by serial number, so its quantity must be whole units.`);
    const want = need.qty.toNumber();
    if (want > MAX_SERIALS) throw badRequest(`${label(i)}: enter at most ${MAX_SERIALS} units of ${item.name} on one line.`);
    if (serials.length !== want) {
      throw badRequest(
        `${label(i)}: enter ${want} serial ${want === 1 ? "number" : "numbers"} of ${item.name}, one for each unit${serials.length ? ` (you entered ${serials.length})` : ""}.`,
      );
    }
    const bad = serials.find((s) => !SERIAL_RE.test(s));
    if (bad) throw badRequest(`${label(i)}: "${bad}" isn't a serial number. Use letters, digits and - / . _ only, up to 40 characters.`);
    const all = opts.formatOnly ? new Map<string, SerialPlace>() : await places(item.id);
    const godown = godowns.get(need.godownId) ?? "the godown";
    for (const s of serials) {
      const key = `${item.id}|${need.inward ? "in" : "out"}|${s}`;
      if (used.has(key)) throw badRequest(`${label(i)}: serial number ${s} of ${item.name} is entered twice.`);
      used.set(key, i);
      const at = all.get(s);
      if (need.inward) {
        if (at?.godownId) throw conflict(`${label(i)}: serial number ${s} of ${item.name} is already in stock, in ${godowns.get(at.godownId) ?? "a godown"}.`);
        if (at && at.date > date) throw conflict(`${label(i)}: serial number ${s} of ${item.name} last went out on ${formatDate(at.date)}, so it can't come in before that.`);
      } else {
        if (!at?.godownId) throw conflict(`${label(i)}: serial number ${s} of ${item.name} isn't in stock${at ? ` (it went out on ${formatDate(at.date)})` : ""}.`);
        if (at.godownId !== need.godownId) throw conflict(`${label(i)}: serial number ${s} of ${item.name} is in ${godowns.get(at.godownId) ?? "another godown"}, not ${godown}.`);
        if (at.date > date) throw conflict(`${label(i)}: serial number ${s} of ${item.name} only came into ${godown} on ${formatDate(at.date)}.`);
      }
    }
    result.push(serials);
  }
  return result;
}

export type SerialOption = { itemId: string; godownId: string; serial: string };

/** The numbers in stock now, per item and godown, for forms to offer. */
export async function serialStock(workspaceId: string, itemIds?: string[]): Promise<SerialOption[]> {
  const items = await prisma.stockItem.findMany({ where: { workspaceId, serialNumbers: true, ...(itemIds ? { id: { in: itemIds } } : {}) }, select: { id: true } });
  const out: SerialOption[] = [];
  for (const item of items) {
    const places = serialPlaces(await loadMovements(prisma, workspaceId, { to: "9999-12-31", itemId: item.id }));
    for (const [serial, p] of places) if (p.godownId) out.push({ itemId: item.id, godownId: p.godownId, serial });
  }
  return out.sort((a, b) => a.serial.localeCompare(b.serial, "en", { numeric: true }));
}

export type SerialEvent = { serial: string; date: string; itemId: string; itemName: string; godown: string; inward: boolean; label: string; number: string; party: string | null; href: string | null };

/** Every movement of the units whose number contains `q` (at least 3 characters), oldest first. */
export async function serialHistory(workspaceId: string, q: string): Promise<{ events: SerialEvent[]; matches: { serial: string; itemName: string; place: string | null }[] }> {
  const query = q.trim().toUpperCase();
  if (query.length < 3) return { events: [], matches: [] };
  const like = `%${query.replace(/[%_\\]/g, "\\$&")}%`;
  // Items with a line, or opening stock, carrying a matching number.
  const hits = await prisma.$queryRaw<{ itemId: string }[]>`
    SELECT DISTINCT "stockItemId" AS "itemId" FROM invoice_lines WHERE "workspaceId" = ${workspaceId} AND "stockItemId" IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(serials) s WHERE s LIKE ${like})
    UNION SELECT DISTINCT "stockItemId" FROM trade_document_lines WHERE "workspaceId" = ${workspaceId} AND "stockItemId" IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(serials) s WHERE s LIKE ${like})
    UNION SELECT DISTINCT "itemId" FROM stock_journal_lines WHERE "workspaceId" = ${workspaceId} AND EXISTS (SELECT 1 FROM unnest(serials) s WHERE s LIKE ${like})
    UNION SELECT DISTINCT "itemId" FROM stock_openings WHERE "workspaceId" = ${workspaceId} AND EXISTS (SELECT 1 FROM unnest(serials) s WHERE s LIKE ${like})`;
  if (!hits.length) return { events: [], matches: [] };
  const [items, godowns] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId, id: { in: hits.map((h) => h.itemId) } }, select: { id: true, name: true } }),
    prisma.godown.findMany({ where: { workspaceId }, select: { id: true, name: true } }),
  ]);
  const godownName = new Map(godowns.map((g) => [g.id, g.name]));
  const events: SerialEvent[] = [];
  const matches: { serial: string; itemName: string; place: string | null }[] = [];
  for (const item of items) {
    const movements = (await loadMovements(prisma, workspaceId, { to: "9999-12-31", itemId: item.id })).filter((m) => m.serials?.length).sort(serialTime);
    for (const m of movements) {
      for (const s of m.serials!.filter((x) => x.includes(query))) {
        events.push({
          serial: s, date: m.date, itemId: item.id, itemName: item.name, godown: godownName.get(m.godownId) ?? "", inward: m.qty.gt(0),
          label: m.ref?.label ?? "Opening stock", number: m.ref?.number ? `${m.ref.number}` : "", party: m.ref?.party ?? null, href: m.ref?.href ?? null,
        });
      }
    }
    for (const [serial, p] of serialPlaces(movements)) if (serial.includes(query)) matches.push({ serial, itemName: item.name, place: p.godownId ? godownName.get(p.godownId) ?? "" : null });
  }
  return { events, matches: matches.sort((a, b) => a.serial.localeCompare(b.serial)).slice(0, 200) };
}
