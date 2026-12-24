import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/auth/crypto";
import { errorResponse } from "@/lib/api";
import { runDailyJob } from "@/lib/daily-job";
import { runScheduledSummaries } from "@/lib/summaries";

export const maxDuration = 300;

/**
 * Scheduler entry point. The daily run makes the recurring invoices that are due and set to be made by
 * themselves (Invoices and bills → Recurring invoices), sends the daily summary emails and makes the
 * automatic backups that are due (workspaces turn them on in Settings → Backup). The monthly run sends the
 * monthly summaries.
 *   POST /api/cron/summaries?period=daily   with header  Authorization: Bearer <CRON_SECRET>
 * GET is accepted too because Vercel Cron calls with GET (sending that same
 * header when CRON_SECRET is set). Disabled unless CRON_SECRET is set.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: { code: "DISABLED", message: "CRON_SECRET is not configured" } }, { status: 404 });
  const auth = req.headers.get("authorization") ?? "";
  if (!safeEqual(auth, `Bearer ${secret}`)) return NextResponse.json({ error: { code: "UNAUTHENTICATED", message: "Invalid scheduler credentials" } }, { status: 401 });
  const period = req.nextUrl.searchParams.get("period");
  if (period !== "daily" && period !== "monthly") return NextResponse.json({ error: { code: "BAD_REQUEST", message: "period must be daily or monthly" } }, { status: 400 });
  try {
    return NextResponse.json({ period, ...(period === "daily" ? await runDailyJob() : { results: await runScheduledSummaries("monthly") }) });
  } catch (e) {
    return errorResponse(e, req.nextUrl.pathname);
  }
}

export const GET = POST;
