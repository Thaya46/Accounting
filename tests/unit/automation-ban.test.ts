import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const destroySession = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/auth/session", () => ({ destroySession }));

import { middleware } from "@/middleware";
import { POST as flag } from "@/app/api/security/flag/route";
import { BAN_COOKIE, BAN_SECONDS } from "@/lib/security/agents";
import { TRIPWIRE_SCRIPT } from "@/lib/security/tripwire";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const request = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new NextRequest(`https://bizacc.example${path}`, { method: init.method ?? "GET", headers: { "user-agent": CHROME, host: "bizacc.example", ...init.headers }, body: init.body });

describe("a browser caught in the page", () => {
  it("is signed out and refused for a while, with the reason logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await flag(
      request("/api/security/flag", { method: "POST", headers: { origin: "https://bizacc.example", "content-type": "application/json" }, body: JSON.stringify({ reason: "injected script used querySelector", path: "/w/x/dashboard" }) }),
    );
    expect(res.status).toBe(204);
    expect(destroySession).toHaveBeenCalledOnce();
    const cookie = res.cookies.get(BAN_COOKIE);
    expect(cookie?.value).toBe("1");
    expect(cookie?.maxAge).toBe(BAN_SECONDS);
    expect(cookie?.httpOnly).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("injected script used querySelector"));
    warn.mockRestore();
  });

  it("cannot be triggered by another site", async () => {
    destroySession.mockClear();
    for (const headers of [{ origin: "https://evil.example" }, {} as Record<string, string>]) {
      const res = await flag(request("/api/security/flag", { method: "POST", headers, body: "{}" }));
      expect(res.status).toBe(403);
      expect(res.cookies.get(BAN_COOKIE)).toBeUndefined();
    }
    expect(destroySession).not.toHaveBeenCalled();
  });

  it("gets the Banned page on every later request until the cookie runs out", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(middleware(request("/login")).headers.get("x-middleware-next")).toBe("1");
    const page = middleware(request("/login", { headers: { cookie: `${BAN_COOKIE}=1` } }));
    expect(page.status).toBe(403);
    const api = middleware(request("/api/auth/login", { method: "POST", headers: { cookie: `${BAN_COOKIE}=1` } }));
    expect(api.status).toBe(403);
    warn.mockRestore();
  });

  it("ships the tripwire as plain, self-contained JavaScript", () => {
    expect(() => new Function(TRIPWIRE_SCRIPT)).not.toThrow();
    expect(TRIPWIRE_SCRIPT).not.toMatch(/<\/script/i);
  });
});
