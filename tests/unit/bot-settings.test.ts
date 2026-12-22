import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  platformSettings: { findUnique: vi.fn() },
  $executeRaw: vi.fn(async () => 1),
}));
vi.mock("@/lib/db", () => ({ prisma: db }));

import { botSettings, forgetBotSettings, recordBlock, resetBlockThrottle } from "@/lib/security/settings";
import { DEFAULT_BOT_SETTINGS } from "@/lib/security/agents";

const row = {
  botProtection: true, botBrowserMode: "LOG", botAiMode: "OFF", botPageMode: "BLOCK", botIdMode: "BLOCK", botStrongMode: "BLOCK",
  botAllowedIps: ["203.0.113.0/24"], bannedTitle: "Access denied", bannedMessage: "People only.",
};
const hit = (ip = "198.51.100.7") => ({ ip, check: "BROWSER" as const, logOnly: false, reason: "automated user agent", path: "/login", userAgent: "curl/8.9.1" });
// The count is the 9th value in the INSERT (id, hour, ip, check, logOnly, reason, path, userAgent, count).
const countOf = (call: unknown[]) => call[9];
const inserts = () => (db.$executeRaw.mock.calls as unknown as [TemplateStringsArray, ...unknown[]][]).filter((c) => c[0].join("?").includes("INSERT"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:05:00Z"));
  forgetBotSettings();
  resetBlockThrottle();
  db.platformSettings.findUnique.mockReset();
  db.$executeRaw.mockClear();
  vi.spyOn(Math, "random").mockReturnValue(0.5); // no clean-up of old rows unless a test asks
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the Super Admin's settings", () => {
  it("are read once and kept for 30 seconds", async () => {
    db.platformSettings.findUnique.mockResolvedValue(row);
    const s = await botSettings();
    expect(s).toEqual({ enabled: true, modes: { BROWSER: "LOG", AI: "OFF", PAGE: "BLOCK", BOTID: "BLOCK", STRONG: "BLOCK" }, allowedIps: ["203.0.113.0/24"], bannedTitle: "Access denied", bannedMessage: "People only." });
    await botSettings();
    expect(db.platformSettings.findUnique).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(31_000);
    await botSettings();
    expect(db.platformSettings.findUnique).toHaveBeenCalledTimes(2);
    // Saving clears the copy at once.
    forgetBotSettings();
    await botSettings();
    expect(db.platformSettings.findUnique).toHaveBeenCalledTimes(3);
  });

  it("fall back to the last ones read, or to the defaults, if the database can't be read", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    db.platformSettings.findUnique.mockRejectedValue(new Error("connection refused"));
    expect(await botSettings()).toEqual(DEFAULT_BOT_SETTINGS);
    expect(DEFAULT_BOT_SETTINGS.modes).toEqual({ BROWSER: "BLOCK", AI: "BLOCK", PAGE: "BLOCK", BOTID: "BLOCK", STRONG: "OFF" });

    db.platformSettings.findUnique.mockResolvedValueOnce(row);
    vi.advanceTimersByTime(31_000);
    expect((await botSettings()).bannedTitle).toBe("Access denied");
    vi.advanceTimersByTime(31_000);
    expect((await botSettings()).bannedTitle).toBe("Access denied");
    quiet.mockRestore();
  });

  it("ignore a mode that isn't one of block, log only or off", async () => {
    db.platformSettings.findUnique.mockResolvedValue({ ...row, botAiMode: "NOPE" });
    expect((await botSettings()).modes.AI).toBe("BLOCK");
  });
});

describe("recording what was caught", () => {
  it("writes each address and check at most once a minute, adding up the rest", async () => {
    await recordBlock(hit());
    await recordBlock(hit());
    await recordBlock(hit());
    expect(inserts()).toHaveLength(1);
    expect(countOf(inserts()[0])).toBe(1);
    vi.advanceTimersByTime(61_000);
    await recordBlock(hit());
    expect(inserts()).toHaveLength(2);
    expect(countOf(inserts()[1])).toBe(3); // the two held back plus this one
    // Another address is its own row.
    await recordBlock(hit("198.51.100.8"));
    expect(inserts()).toHaveLength(3);
  });

  it("writes at most 120 rows a minute, however many addresses a flood uses", async () => {
    for (let i = 0; i < 300; i++) await recordBlock(hit(`10.0.${i >> 8}.${i & 255}`));
    expect(inserts()).toHaveLength(120);
    vi.advanceTimersByTime(60_000);
    await recordBlock(hit("10.9.9.9"));
    expect(inserts()).toHaveLength(121);
  });

  it("now and then drops rows older than 90 days, and never fails the request", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.001);
    await recordBlock(hit());
    expect((db.$executeRaw.mock.calls as unknown as [TemplateStringsArray][]).some((c) => c[0].join("?").includes("DELETE FROM automation_blocks"))).toBe(true);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    db.$executeRaw.mockRejectedValueOnce(new Error("too many connections"));
    await expect(recordBlock(hit("198.51.100.9"))).resolves.toBeUndefined();
    quiet.mockRestore();
  });
});
