/**
 * Request-level signs of automation that any runtime (middleware included) can
 * check: user agents of headless browsers, AI agents and crawlers, HTTP
 * libraries, and Web Bot Auth signatures (used by ChatGPT's agent). Also the
 * Super Admin's settings for each check, and the IP allow-list. No imports:
 * this file runs in middleware, on the server and in the browser.
 */
export const AUTOMATION_PATH = "/automation-detected";
export const AUTOMATION_MESSAGE = "Banned. This is not an authorised browser.";
/** Set when the strong check catches a browser; while it lasts, every request from it is refused. */
export const BAN_COOKIE = "bz_blocked";
export const BAN_SECONDS = 15 * 60;

/** The checks the Super Admin can switch: user agents of automated browsers and scripts, AI agents, the in-page check, BotID on saves, the strong check. */
export const BOT_CHECKS = ["BROWSER", "AI", "PAGE", "BOTID", "STRONG"] as const;
export type BotCheck = (typeof BOT_CHECKS)[number];
/** BLOCK: refuse. LOG: let through, but record it. OFF: don't check. */
export const BOT_MODES = ["BLOCK", "LOG", "OFF"] as const;
export type BotMode = (typeof BOT_MODES)[number];

export type BotSettings = {
  enabled: boolean;
  modes: Record<BotCheck, BotMode>;
  allowedIps: string[];
  bannedTitle: string;
  bannedMessage: string;
};
export const DEFAULT_BOT_SETTINGS: BotSettings = {
  enabled: true,
  modes: { BROWSER: "BLOCK", AI: "BLOCK", PAGE: "BLOCK", BOTID: "BLOCK", STRONG: "OFF" },
  allowedIps: [],
  bannedTitle: "Banned",
  bannedMessage: "This is not an authorised browser.",
};
export const BOT_CHECK_LABEL: Record<BotCheck, string> = {
  BROWSER: "Automated browsers and scripts",
  AI: "AI agents and crawlers",
  PAGE: "In-page check",
  BOTID: "Vercel BotID on saves",
  STRONG: "Strong check",
};

/** What a check does under these settings; the master switch turns every check off. */
export const botMode = (s: BotSettings, check: BotCheck): BotMode => (s.enabled ? s.modes[check] : "OFF");

// AI agents first: Claude's own browser also says Electron.
const AI_UA =
  /\bClaude\/\d|GPTBot|ChatGPT-User|ChatGPT Agent|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|Claude-Web|anthropic-ai|PerplexityBot|Perplexity-User|Bytespider|CCBot|cohere-ai|meta-externalagent|MistralAI-User|DuckAssistBot/i;
const BROWSER_UA =
  /HeadlessChrome|HeadlessEdg|PhantomJS|SlimerJS|HtmlUnit|Selenium|WebDriver|Puppeteer|Playwright|Electron\/|python-requests|python-httpx|aiohttp|curl\/|Wget|Go-http-client|okhttp|axios\/|node-fetch|undici|Scrapy|libwww-perl|Java\//i;

export type Finding = { check: "BROWSER" | "AI"; reason: string };

/** Why a request looks automated, and which check that falls under, or null. */
export function automationByHeaders(get: (name: string) => string | null): Finding | null {
  const ua = (get("user-agent") ?? "").trim();
  if (!ua || ua === "node") return { check: "BROWSER", reason: "no browser user agent" };
  if (AI_UA.test(ua)) return { check: "AI", reason: "AI agent or crawler" };
  if (BROWSER_UA.test(ua)) return { check: "BROWSER", reason: "automated user agent" };
  if (/HeadlessChrome|HeadlessEdg/i.test(get("sec-ch-ua") ?? "")) return { check: "BROWSER", reason: "headless browser" };
  if (get("signature-agent") || /web-bot-auth/i.test(get("signature-input") ?? "")) return { check: "AI", reason: "signed AI agent" };
  return null;
}

/**
 * The visitor's IP address. CLIENT_IP_HEADER names the one header the host's proxy always sets itself
 * (do-connecting-ip on DigitalOcean App Platform, x-real-ip behind nginx); then nothing a visitor sends is
 * believed. Without it: the first in X-Forwarded-For (Vercel overwrites that header), else X-Real-IP.
 */
export function clientIp(get: (name: string) => string | null): string {
  const trusted = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (trusted) return (get(trusted)?.split(",").pop() ?? "").trim().slice(0, 45);
  return (get("x-forwarded-for")?.split(",")[0] ?? get("x-real-ip") ?? "").trim().slice(0, 45);
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;
const toInt = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);

/** An allow-list entry: an IPv4 or IPv6 address, or an IPv4 range such as 203.0.113.0/24. */
export function validAllowEntry(entry: string): boolean {
  const [ip, bits, extra] = entry.split("/");
  if (extra !== undefined) return false;
  if (bits !== undefined) return IPV4.test(ip) && /^\d{1,2}$/.test(bits) && Number(bits) <= 32;
  return IPV4.test(ip) || (ip.includes(":") && IPV6.test(ip));
}

/** True when the IP is on the allow-list (exact address, or inside an IPv4 range). */
export function ipAllowed(rawIp: string, list: string[]): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
  if (!ip) return false;
  for (const entry of list) {
    const [base, bits] = entry.trim().toLowerCase().split("/");
    if (bits === undefined) {
      if (base === ip) return true;
      continue;
    }
    if (!IPV4.test(ip) || !IPV4.test(base)) continue;
    const n = Number(bits);
    const mask = n === 0 ? 0 : (~0 << (32 - n)) >>> 0;
    if (((toInt(ip) & mask) >>> 0) === ((toInt(base) & mask) >>> 0)) return true;
  }
  return false;
}
