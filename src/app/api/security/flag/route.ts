import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { destroySession } from "@/lib/auth/session";
import { secureCookieFor } from "@/lib/auth/secure-cookie";
import { BAN_COOKIE, BAN_SECONDS } from "@/lib/security/agents";

/**
 * The page caught automation (AutomationGuard). Sign the session out and refuse
 * this browser for a while; the reason goes to the server log, never to the screen.
 * Not wrapped in route(): it must work even when BotID would refuse the request.
 */
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let sameOrigin = false;
  try {
    sameOrigin = !!origin && new URL(origin).host === host;
  } catch {}
  // Another site must not be able to sign people out or lock their browser.
  if (!sameOrigin) return NextResponse.json({ error: { code: "FORBIDDEN", message: "Cross-origin request rejected" } }, { status: 403 });

  const body = (await req.json().catch(() => null)) as { reason?: unknown; path?: unknown } | null;
  const reason = String(body?.reason ?? "unknown").replace(/\s+/g, " ").slice(0, 300);
  const path = String(body?.path ?? "").slice(0, 200);
  console.warn(`[automation] blocked in the page (${reason}) on ${path}`);

  await destroySession().catch((e) => console.error("[automation] could not end the session", e));
  const res = new NextResponse(null, { status: 204 });
  res.cookies.set(BAN_COOKIE, "1", {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookieFor(req.headers.get("x-forwarded-proto"), env.cookieSecure, env.isProduction),
    path: "/",
    maxAge: BAN_SECONDS,
  });
  return res;
}
