import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { automationByHeaders } from "@/lib/security/agents";

const state = vi.hoisted(() => ({ headers: {} as Record<string, string>, verdict: { isBot: false } as { isBot: boolean } | Error }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(state.headers) }));
vi.mock("botid/server", () => ({
  checkBotId: vi.fn(async () => {
    if (state.verdict instanceof Error) throw state.verdict;
    return { ...state.verdict, isHuman: !state.verdict.isBot, isVerifiedBot: false, bypassed: false };
  }),
}));

const ask = (h: Record<string, string>) => automationByHeaders((name) => h[name] ?? null);
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("request signs of automation", () => {
  it("lets ordinary browsers through", () => {
    for (const ua of [
      CHROME,
      `${CHROME} Edg/131.0.0.0`,
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    ])
      expect(ask({ "user-agent": ua, "sec-ch-ua": '"Chromium";v="131", "Google Chrome";v="131"' })).toBeNull();
  });

  it("stops headless browsers, Claude's browser, AI agents and scripts", () => {
    expect(ask({ "user-agent": CHROME.replace("Chrome/", "HeadlessChrome/") })).toBe("automated user agent");
    expect(ask({ "user-agent": `${CHROME.replace("Chrome/", "HeadlessChrome/")} Edg/159.0.0.0` })).toBe("automated user agent");
    expect(ask({ "user-agent": CHROME, "sec-ch-ua": '"HeadlessChrome";v="131"' })).toBe("headless browser");
    expect(ask({ "user-agent": CHROME.replace("Chrome/", "Claude/19.39161.4 Chrome/") })).toBe("automated user agent");
    for (const ua of ["Mozilla/5.0 (compatible; ClaudeBot/1.0)", "Mozilla/5.0 ChatGPT-User/1.0", "Mozilla/5.0 (compatible; PerplexityBot/1.0)", "python-requests/2.32.3", "curl/8.9.1", "axios/1.7.7", "Go-http-client/2.0"])
      expect(ask({ "user-agent": ua })).toBe("automated user agent");
    expect(ask({ "user-agent": CHROME, "signature-agent": '"https://chatgpt.com"' })).toBe("signed AI agent");
    expect(ask({ "user-agent": CHROME, "signature-input": 'sig1=("@authority");tag="web-bot-auth"' })).toBe("signed AI agent");
    expect(ask({})).toBe("no browser user agent");
  });
});

describe("Vercel BotID on saves", () => {
  let mod: typeof import("@/lib/security/automation");
  let checkBotId: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    vi.resetModules();
    state.headers = {};
    state.verdict = { isBot: false };
    mod = await import("@/lib/security/automation");
    checkBotId = (await import("botid/server")).checkBotId as unknown as ReturnType<typeof vi.fn>;
    checkBotId.mockClear();
  });
  afterEach(() => {
    delete process.env.VERCEL;
  });

  it("only runs on Vercel", async () => {
    state.verdict = { isBot: true };
    expect(await mod.isAutomatedRequest()).toBe(false);
    expect(checkBotId).not.toHaveBeenCalled();
    process.env.VERCEL = "1";
    expect(await mod.isAutomatedRequest()).toBe(true);
    expect(checkBotId).toHaveBeenCalledWith(expect.objectContaining({ advancedOptions: { checkLevel: "basic" } }));
  });

  it("lets people through when the check itself fails", async () => {
    process.env.VERCEL = "1";
    state.verdict = new Error("The 'x-vercel-oidc-token' header is missing from the request.");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await mod.isAutomatedRequest()).toBe(false);
    quiet.mockRestore();
  });

  it("checks server actions, but not page loads", async () => {
    process.env.VERCEL = "1";
    state.verdict = { isBot: true };
    state.headers = { accept: "text/html" };
    expect(await mod.automatedAction()).toBe(false);
    expect(checkBotId).not.toHaveBeenCalled();
    state.headers = { "next-action": "7f3a", referer: "https://bizacc.example/admin/workspaces/w1" };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await mod.automatedAction()).toBe(true);
    expect(warn).toHaveBeenCalledWith("[automation] blocked by BotID: server action from /admin/workspaces/w1");
    warn.mockRestore();
    state.verdict = { isBot: false };
    vi.resetModules();
    mod = await import("@/lib/security/automation");
    expect(await mod.automatedAction()).toBe(false);
  });

  it("doesn't check the page an action redirects to", async () => {
    // Next.js renders a redirect target with an internal GET that forwards the
    // action's headers without `next-action`. BotID would see Vercel's server.
    process.env.VERCEL = "1";
    state.verdict = { isBot: true };
    state.headers = { "content-type": "multipart/form-data; boundary=x", rsc: "1", cookie: "vl_session=s" };
    expect(await mod.automatedAction()).toBe(false);
    state.headers = { "content-type": "application/x-www-form-urlencoded" };
    expect(await mod.automatedAction()).toBe(false);
    expect(checkBotId).not.toHaveBeenCalled();
  });
});
