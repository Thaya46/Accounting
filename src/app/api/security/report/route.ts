import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { destroySession } from "@/lib/auth/session";
import { secureCookieFor } from "@/lib/auth/secure-cookie";
import { BAN_COOKIE, BAN_SECONDS, botMode, clientIp, ipAllowed } from "@/lib/security/agents";
import { botSettings, recordBlock } from "@/lib/security/settings";

/**
 * The page caught automation (AutomationGuard): the in-page check or the strong check.
 * It is recorded for the Super Admin; a catch by the strong check, while it blocks,
 * also signs the session out and refuses this browser for 15 minutes.
 * Not wrapped in route(): it must work even when BotID would refuse the request.
 */
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let sameOrigin = false;
  try {
    sameOrigin = !!origin && new URL(origin).host === host;
  } catch {}
  // Another site must not be able to sign people out, lock their browser or fill the list.
  if (!sameOrigin) return NextResponse.json({ error: { code: "FORBIDDEN", message: "Cross-origin request rejected" } }, { status: 403 });

  const body = (await req.json().catch(() => null)) as { check?: unknown; reason?: unknown; path?: unknown } | null;
  const check = body?.check === "STRONG" ? "STRONG" : "PAGE";
  const reason = String(body?.reason ?? "unknown").replace(/\s+/g, " ").slice(0, 300);
  const path = String(body?.path ?? "").slice(0, 200);
  const get = (name: string) => req.headers.get(name);
  const ip = clientIp(get);
  const settings = await botSettings();
  const mode = ipAllowed(ip, settings.allowedIps) ? "OFF" : botMode(settings, check);
  if (mode === "OFF") return new NextResponse(null, { status: 204 });

  const logOnly = mode === "LOG";
  console.warn(`[automation] ${logOnly ? "seen (log only)" : "blocked"} in the page by the ${check === "STRONG" ? "strong" : "in-page"} check (${reason}) on ${path}`);
  await recordBlock({ ip, check, logOnly, reason, path, userAgent: get("user-agent") ?? "" });
  const res = new NextResponse(null, { status: 204 });
  if (check === "STRONG" && !logOnly) {
    await destroySession().catch((e) => console.error("[automation] could not end the session", e));
    res.cookies.set(BAN_COOKIE, "1", {
      httpOnly: true,
      sameSite: "lax",
      secure: secureCookieFor(req.headers.get("x-forwarded-proto"), env.cookieSecure, env.isProduction),
      path: "/",
      maxAge: BAN_SECONDS,
    });
  }
  return res;
}
