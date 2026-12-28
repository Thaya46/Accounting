import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { AUTOMATION_MESSAGE, BAN_COOKIE, automationByHeaders, botMode, clientIp, ipAllowed, type BotCheck } from "@/lib/security/agents";
import { contentSecurityPolicy } from "@/lib/security/csp";
import { botSettings, recordBlock } from "@/lib/security/settings";

/** Lets the request through with a fresh script nonce: Next.js reads it from the request, the browser enforces it from the response. */
function proceed(req: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("content-security-policy", csp);
  return res;
}

/**
 * Turns away requests that announce themselves as automated before any page or API runs,
 * as the Super Admin has set it (Bot protection): block, record only, or let through.
 * The settings are read only for requests that look automated, so people's requests cost nothing extra.
 */
export async function middleware(req: NextRequest, event: NextFetchEvent) {
  const get = (name: string) => req.headers.get(name);
  const banned = req.cookies.has(BAN_COOKIE);
  const found: { check: BotCheck; reason: string } | null = banned ? { check: "STRONG", reason: "caught by the strong check earlier" } : automationByHeaders(get);
  if (!found) return proceed(req);

  const settings = await botSettings();
  const ip = clientIp(get);
  const mode = ipAllowed(ip, settings.allowedIps) ? "OFF" : botMode(settings, found.check);
  if (mode === "OFF") {
    // The strong check was switched off (or this IP allowed): lift its ban.
    const res = proceed(req);
    if (banned) res.cookies.delete(BAN_COOKIE);
    return res;
  }
  const path = req.nextUrl.pathname;
  const logOnly = mode === "LOG";
  // The screen doesn't say why; the log and the Super Admin's list of blocks do, so a wrongly blocked person can be traced.
  console.warn(`[automation] ${logOnly ? "seen (log only)" : "blocked"} (${found.reason}): ${req.method} ${path}`);
  // A banned browser was recorded when it was caught; its later requests aren't counted again.
  if (!banned) event.waitUntil(recordBlock({ ip, check: found.check, logOnly, reason: found.reason, path, userAgent: get("user-agent") ?? "" }));
  if (logOnly) return proceed(req);
  if (path.startsWith("/api/")) {
    return NextResponse.json({ error: { code: "AUTOMATION_DETECTED", message: AUTOMATION_MESSAGE } }, { status: 403 });
  }
  return new NextResponse(blockedPage(settings.bannedTitle, settings.bannedMessage), { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });
}

export const config = {
  // Node.js, so the settings can be read from the database.
  runtime: "nodejs",
  // Static files, images and the cron job (called with its secret) and the host's health check are left alone.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|api/cron/|api/health$).*)"],
};

const ICON = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Same look as BannedNotice (src/components/security/banned-notice.tsx), in plain HTML because no page runs here.
function blockedPage(title: string, message: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)} · BIZACC</title>
<style>
:root{--bg:#f2f6fb;--card:#fff;--border:#dde6f1;--muted:#54657f;--red:#c81a40;--red-soft:rgba(200,26,64,.1)}
@media (prefers-color-scheme:dark){:root{--bg:#060e1c;--card:#0d1a30;--border:#1c2f4e;--muted:#93a7c4;--red:#ff7d92;--red-soft:rgba(255,125,146,.13)}}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:100%;max-width:384px;box-sizing:border-box;margin:24px;padding:36px 32px 20px;background:var(--card);border:1px solid var(--border);border-radius:16px;box-shadow:0 20px 40px rgba(15,23,42,.12);text-align:center}
.icon{width:64px;height:64px;margin:0 auto;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--red-soft);color:var(--red)}
h1{margin:20px 0 0;font-size:30px;font-weight:600;letter-spacing:-.01em;color:var(--red)}
p{margin:8px 0 0;font-size:16px;color:var(--muted)}
footer{margin-top:32px;padding-top:16px;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:center;gap:6px;font-size:12px;color:var(--muted)}
</style></head>
<body><main>
<div class="icon"><svg width="32" height="32" ${ICON}><circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/></svg></div>
<h1>${escape(title)}</h1>
<p>${escape(message)}</p>
<footer><svg width="14" height="14" ${ICON}><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>Protected by BIZACC security system</footer>
</main></body></html>`;
}
