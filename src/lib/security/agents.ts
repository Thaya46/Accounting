/**
 * Request-level signs of automation that any runtime (middleware included) can
 * check: user agents of headless browsers, AI agents and crawlers, HTTP
 * libraries, and Web Bot Auth signatures (used by ChatGPT's agent).
 */
export const AUTOMATION_PATH = "/automation-detected";
export const AUTOMATION_MESSAGE = "Banned. This is not an authorised browser.";
/** Set when the page catches automation; while it lasts, every request from that browser is refused. */
export const BAN_COOKIE = "bz_blocked";
export const BAN_SECONDS = 15 * 60;

const AGENT_UA =
  /HeadlessChrome|HeadlessEdg|PhantomJS|SlimerJS|HtmlUnit|Selenium|WebDriver|Puppeteer|Playwright|Electron\/|\bClaude\/\d|GPTBot|ChatGPT-User|ChatGPT Agent|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|Claude-Web|anthropic-ai|PerplexityBot|Perplexity-User|Bytespider|CCBot|cohere-ai|meta-externalagent|MistralAI-User|DuckAssistBot|python-requests|python-httpx|aiohttp|curl\/|Wget|Go-http-client|okhttp|axios\/|node-fetch|undici|Scrapy|libwww-perl|Java\//i;

/** Returns why a request looks automated, or null. */
export function automationByHeaders(get: (name: string) => string | null): string | null {
  const ua = (get("user-agent") ?? "").trim();
  if (!ua || ua === "node") return "no browser user agent";
  if (AGENT_UA.test(ua)) return "automated user agent";
  if (/HeadlessChrome|HeadlessEdg/i.test(get("sec-ch-ua") ?? "")) return "headless browser";
  if (get("signature-agent") || /web-bot-auth/i.test(get("signature-input") ?? "")) return "signed AI agent";
  return null;
}
