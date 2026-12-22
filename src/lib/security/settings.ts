/**
 * The Super Admin's bot and automation settings, read from the database at most
 * every 30 seconds per server process, and the record of what the checks caught.
 *
 * If the database can't be read, the last settings read (or the defaults: every
 * check on except the strong one) are used, so protection never silently stops.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { BOT_MODES, DEFAULT_BOT_SETTINGS, type BotCheck, type BotMode, type BotSettings } from "./agents";

const TTL_MS = 30_000;
let cache: { at: number; value: BotSettings } | null = null;

const mode = (v: string | null | undefined, fallback: BotMode): BotMode => ((BOT_MODES as readonly string[]).includes(v ?? "") ? (v as BotMode) : fallback);

/** The settings straight from the database (the Super Admin page); throws if it can't be read. */
export async function loadBotSettings(): Promise<BotSettings> {
  const row = await prisma.platformSettings.findUnique({
    where: { id: "platform" },
    select: { botProtection: true, botBrowserMode: true, botAiMode: true, botPageMode: true, botIdMode: true, botStrongMode: true, botAllowedIps: true, bannedTitle: true, bannedMessage: true },
  });
  const d = DEFAULT_BOT_SETTINGS;
  return row
    ? {
        enabled: row.botProtection,
        modes: {
          BROWSER: mode(row.botBrowserMode, d.modes.BROWSER), AI: mode(row.botAiMode, d.modes.AI), PAGE: mode(row.botPageMode, d.modes.PAGE),
          BOTID: mode(row.botIdMode, d.modes.BOTID), STRONG: mode(row.botStrongMode, d.modes.STRONG),
        },
        allowedIps: row.botAllowedIps ?? [],
        bannedTitle: row.bannedTitle || d.bannedTitle,
        bannedMessage: row.bannedMessage || d.bannedMessage,
      }
    : d;
}

export async function botSettings(): Promise<BotSettings> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  try {
    const value = await loadBotSettings();
    cache = { at: Date.now(), value };
    return value;
  } catch (e) {
    console.error("[automation] could not read the bot settings; using the last known ones", e);
    return cache?.value ?? DEFAULT_BOT_SETTINGS;
  }
}

/** After the Super Admin saves: this process uses the new settings at once, the others within 30 seconds. */
export function forgetBotSettings() {
  cache = null;
}

// ── Recording what the checks caught ───────────────────────────────────────
// One row per IP, check and hour, with a count. Each process writes a given row
// at most once a minute (adding up what it saw meanwhile) and at most 120 rows a
// minute in all, so a flood of bots can't flood the database.

type Hit = { ip: string; check: BotCheck; logOnly: boolean; reason: string; path: string; userAgent: string };
const WRITE_EVERY_MS = 60_000;
const MAX_WRITES_PER_MINUTE = 120;
const KEEP_DAYS = 90;
const seen = new Map<string, { lastWrite: number; unsaved: number }>();
let minute = { start: 0, writes: 0 };

export async function recordBlock(hit: Hit): Promise<void> {
  const now = Date.now();
  const hour = new Date(Math.floor(now / 3_600_000) * 3_600_000);
  const key = `${hour.getTime()}|${hit.ip}|${hit.check}|${hit.logOnly}`;
  const entry = seen.get(key) ?? { lastWrite: 0, unsaved: 0 };
  entry.unsaved += 1;
  seen.set(key, entry);
  if (now - entry.lastWrite < WRITE_EVERY_MS) return;
  if (now - minute.start >= 60_000) minute = { start: now, writes: 0 };
  if (minute.writes >= MAX_WRITES_PER_MINUTE) return;
  minute.writes += 1;
  const count = entry.unsaved;
  entry.lastWrite = now;
  entry.unsaved = 0;
  if (seen.size > 5000) for (const [k, v] of seen) if (now - v.lastWrite > 3_600_000) seen.delete(k);
  const cut = (v: string, n: number) => v.replace(/[\u0000-\u001f]/g, " ").slice(0, n);
  try {
    await prisma.$executeRaw`
      INSERT INTO automation_blocks (id, hour, ip, "check", "logOnly", reason, path, "userAgent", count, "firstAt", "lastAt")
      VALUES (${randomUUID()}, ${hour}, ${cut(hit.ip || "unknown", 45)}, ${hit.check}, ${hit.logOnly}, ${cut(hit.reason, 300)}, ${cut(hit.path, 200)}, ${cut(hit.userAgent, 300)}, ${count}, now(), now())
      ON CONFLICT (hour, ip, "check", "logOnly") DO UPDATE SET count = automation_blocks.count + EXCLUDED.count, "lastAt" = now(),
        reason = EXCLUDED.reason, path = EXCLUDED.path, "userAgent" = EXCLUDED."userAgent"`;
    // Now and then, drop what is older than 90 days.
    if (Math.random() < 0.02) await prisma.$executeRaw`DELETE FROM automation_blocks WHERE "lastAt" < now() - make_interval(days => ${KEEP_DAYS})`;
  } catch (e) {
    console.error("[automation] could not record a block", e);
  }
}

/** For tests: start with nothing seen. */
export function resetBlockThrottle() {
  seen.clear();
  minute = { start: 0, writes: 0 };
}
