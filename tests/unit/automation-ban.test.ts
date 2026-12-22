import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextFetchEvent } from "next/server";
import { BAN_COOKIE, BAN_SECONDS, DEFAULT_BOT_SETTINGS, ipAllowed, validAllowEntry, type BotSettings } from "@/lib/security/agents";

const state = vi.hoisted(() => ({
  settings: null as unknown as BotSettings,
  botSettings: vi.fn(),
  recordBlock: vi.fn(async () => {}),
  destroySession: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/session", () => ({ destroySession: state.destroySession }));
vi.mock("@/lib/security/settings", () => ({ botSettings: state.botSettings, recordBlock: state.recordBlock }));

import { middleware } from "@/middleware";
import { POST as report } from "@/app/api/security/report/route";
import { TRIPWIRE_SCRIPT } from "@/lib/security/tripwire";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const request = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new NextRequest(`https://bizacc.example${path}`, {
    method: init.method ?? "GET",
    headers: { "user-agent": CHROME, host: "bizacc.example", "x-forwarded-for": "198.51.100.7", ...init.headers },
    body: init.body,
  });
const event = () => ({ waitUntil: vi.fn() }) as unknown as NextFetchEvent & { waitUntil: ReturnType<typeof vi.fn> };
const passes = (res: Response) => res.headers.get("x-middleware-next") === "1";
const caught = (check: "PAGE" | "STRONG", headers: Record<string, string> = {}) =>
  report(
    request("/api/security/report", {
      method: "POST",
      headers: { origin: "https://bizacc.example", "content-type": "application/json", ...headers },
      body: JSON.stringify({ check, reason: "injected script used querySelector", path: "/w/x/dashboard" }),
    }),
  );

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  state.settings = structuredClone(DEFAULT_BOT_SETTINGS);
  state.botSettings.mockReset().mockImplementation(async () => state.settings);
  state.recordBlock.mockClear();
  state.destroySession.mockClear();
  warn?.mockRestore();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("requests that announce themselves as automated", () => {
  it("lets people through without reading the settings", async () => {
    expect(passes(await middleware(request("/login"), event()))).toBe(true);
    expect(state.botSettings).not.toHaveBeenCalled();
  });

  it("blocks them with the Super Admin's words, and records it", async () => {
    state.settings.bannedTitle = "Access denied";
    state.settings.bannedMessage = "Only people may use <BIZACC>.";
    const ev = event();
    const res = await middleware(request("/login", { headers: { "user-agent": "curl/8.9.1" } }), ev);
    expect(res.status).toBe(403);
    const html = await res.text();
    expect(html).toContain("<h1>Access denied</h1>");
    expect(html).toContain("Only people may use &lt;BIZACC&gt;.");
    expect(html).toContain("Protected by BIZACC security system");
    expect(ev.waitUntil).toHaveBeenCalledOnce();
    expect(state.recordBlock).toHaveBeenCalledWith(expect.objectContaining({ ip: "198.51.100.7", check: "BROWSER", logOnly: false, path: "/login", userAgent: "curl/8.9.1" }));
    const api = await middleware(request("/api/auth/me", { headers: { "user-agent": "Mozilla/5.0 (compatible; GPTBot/1.2)" } }), event());
    expect(api.status).toBe(403);
    expect((await api.json()).error.code).toBe("AUTOMATION_DETECTED");
  });

  it("lets them through, but records them, on log only", async () => {
    state.settings.modes.BROWSER = "LOG";
    const res = await middleware(request("/login", { headers: { "user-agent": "curl/8.9.1" } }), event());
    expect(passes(res)).toBe(true);
    expect(state.recordBlock).toHaveBeenCalledWith(expect.objectContaining({ check: "BROWSER", logOnly: true }));
    // The AI check is separate and still blocks.
    expect((await middleware(request("/login", { headers: { "user-agent": "ClaudeBot/1.0" } }), event())).status).toBe(403);
  });

  it("doesn't check them when that check, or all protection, is off, or the address is allowed", async () => {
    state.settings.modes.AI = "OFF";
    expect(passes(await middleware(request("/login", { headers: { "user-agent": "GPTBot/1.2" } }), event()))).toBe(true);
    expect((await middleware(request("/login", { headers: { "user-agent": "curl/8.9.1" } }), event())).status).toBe(403);
    state.recordBlock.mockClear();

    state.settings.allowedIps = ["198.51.100.0/24"];
    expect(passes(await middleware(request("/login", { headers: { "user-agent": "curl/8.9.1" } }), event()))).toBe(true);
    state.settings.allowedIps = [];
    state.settings.enabled = false;
    expect(passes(await middleware(request("/login", { headers: { "user-agent": "curl/8.9.1" } }), event()))).toBe(true);
    expect(state.recordBlock).not.toHaveBeenCalled();
  });
});

describe("a browser caught in the page", () => {
  it("by the strong check: signed out and refused for a while, with the reason recorded", async () => {
    state.settings.modes.STRONG = "BLOCK";
    const res = await caught("STRONG");
    expect(res.status).toBe(204);
    expect(state.destroySession).toHaveBeenCalledOnce();
    const cookie = res.cookies.get(BAN_COOKIE);
    expect(cookie?.value).toBe("1");
    expect(cookie?.maxAge).toBe(BAN_SECONDS);
    expect(cookie?.httpOnly).toBe(true);
    expect(state.recordBlock).toHaveBeenCalledWith(expect.objectContaining({ check: "STRONG", logOnly: false, reason: "injected script used querySelector", path: "/w/x/dashboard" }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("injected script used querySelector"));
  });

  it("by the strong check on log only: recorded, nothing else", async () => {
    state.settings.modes.STRONG = "LOG";
    const res = await caught("STRONG");
    expect(res.cookies.get(BAN_COOKIE)).toBeUndefined();
    expect(state.destroySession).not.toHaveBeenCalled();
    expect(state.recordBlock).toHaveBeenCalledWith(expect.objectContaining({ check: "STRONG", logOnly: true }));
  });

  it("by the in-page check: recorded, never banned (the page shows the screen itself)", async () => {
    state.settings.modes.STRONG = "BLOCK";
    const res = await caught("PAGE");
    expect(res.cookies.get(BAN_COOKIE)).toBeUndefined();
    expect(state.destroySession).not.toHaveBeenCalled();
    expect(state.recordBlock).toHaveBeenCalledWith(expect.objectContaining({ check: "PAGE", logOnly: false }));
  });

  it("is ignored when the check is off or the address is allowed", async () => {
    expect((await caught("STRONG")).status).toBe(204); // the strong check is off by default
    state.settings.modes.STRONG = "BLOCK";
    state.settings.allowedIps = ["198.51.100.7"];
    expect((await caught("STRONG")).cookies.get(BAN_COOKIE)).toBeUndefined();
    expect(state.recordBlock).not.toHaveBeenCalled();
    expect(state.destroySession).not.toHaveBeenCalled();
  });

  it("cannot be reported by another site", async () => {
    state.settings.modes.STRONG = "BLOCK";
    for (const headers of [{ origin: "https://evil.example" }, {} as Record<string, string>]) {
      const res = await report(request("/api/security/report", { method: "POST", headers, body: "{}" }));
      expect(res.status).toBe(403);
      expect(res.cookies.get(BAN_COOKIE)).toBeUndefined();
    }
    expect(state.destroySession).not.toHaveBeenCalled();
    expect(state.recordBlock).not.toHaveBeenCalled();
  });

  it("gets the Banned page on every later request until the cookie runs out, unless the check is switched off", async () => {
    state.settings.modes.STRONG = "BLOCK";
    const banned = { cookie: `${BAN_COOKIE}=1` };
    expect((await middleware(request("/login", { headers: banned }), event())).status).toBe(403);
    expect((await middleware(request("/api/auth/login", { method: "POST", headers: banned }), event())).status).toBe(403);
    // Recorded once, when it was caught; not on every later request.
    expect(state.recordBlock).not.toHaveBeenCalled();

    state.settings.modes.STRONG = "OFF";
    const lifted = await middleware(request("/login", { headers: banned }), event());
    expect(passes(lifted)).toBe(true);
    expect(lifted.headers.get("set-cookie")).toMatch(new RegExp(`${BAN_COOKIE}=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)`));
  });

  it("ships the tripwire as plain, self-contained JavaScript", () => {
    expect(() => new Function(TRIPWIRE_SCRIPT)).not.toThrow();
    expect(TRIPWIRE_SCRIPT).not.toMatch(/<\/script/i);
  });
});

describe("allowed addresses", () => {
  it("accepts addresses and IPv4 ranges, and nothing else", () => {
    for (const ok of ["203.0.113.7", "203.0.113.0/24", "10.0.0.0/8", "0.0.0.0/0", "2001:db8::1", "::1"]) expect(validAllowEntry(ok)).toBe(true);
    for (const bad of ["999.1.1.1", "10.0.0.0/40", "1.2.3", "1.2.3.4/24/1", "abc", "2001:db8::/32", "", "01.2.3.4"]) expect(validAllowEntry(bad)).toBe(false);
  });

  it("matches exact addresses and ranges", () => {
    const list = ["203.0.113.0/24", "198.51.100.7", "2001:DB8::1", "192.0.2.128/25"];
    expect(ipAllowed("203.0.113.250", list)).toBe(true);
    expect(ipAllowed("203.0.114.1", list)).toBe(false);
    expect(ipAllowed("198.51.100.7", list)).toBe(true);
    expect(ipAllowed("198.51.100.70", list)).toBe(false);
    expect(ipAllowed("2001:db8::1", list)).toBe(true);
    expect(ipAllowed("::ffff:198.51.100.7", list)).toBe(true);
    expect(ipAllowed("192.0.2.200", list)).toBe(true);
    expect(ipAllowed("192.0.2.100", list)).toBe(false);
    expect(ipAllowed("", ["0.0.0.0/0"])).toBe(false);
    expect(ipAllowed("8.8.8.8", ["0.0.0.0/0"])).toBe(true);
  });
});
