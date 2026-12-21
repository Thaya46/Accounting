import { NextResponse, type NextRequest } from "next/server";
import { AUTOMATION_MESSAGE, automationByHeaders } from "@/lib/security/agents";

/** Turns away requests that announce themselves as automated before any page or API runs. */
export function middleware(req: NextRequest) {
  const reason = automationByHeaders((name) => req.headers.get(name));
  if (!reason) return NextResponse.next();
  if (req.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: { code: "AUTOMATION_DETECTED", message: AUTOMATION_MESSAGE } }, { status: 403 });
  }
  return new NextResponse(blockedPage(), { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export const config = {
  // Static files, images and the cron job (called by Vercel with its secret) are left alone.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|api/cron/).*)"],
};

function blockedPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Automation detected · BIZACC</title></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f3f6fb;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a">
<main style="max-width:440px;margin:24px;padding:32px;background:#fff;border:1px solid #e2e8f0;border-radius:20px;box-shadow:0 10px 30px rgba(15,23,42,.08)">
<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#b42318">Access blocked</p>
<h1 style="margin:0 0 12px;font-size:24px">Automation detected</h1>
<p style="margin:0;line-height:1.6;color:#475569">BIZACC can only be used by a person in an ordinary browser. Automated browsers, AI agents and scripts are blocked.</p>
</main></body></html>`;
}
