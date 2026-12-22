import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/auth/crypto";
import { runScheduledSummaries } from "@/lib/summaries";
import { runAutoBackups } from "@/lib/workspaces/auto-backup";

export const maxDuration = 300;

/**
 * Scheduler entry point for daily/monthly summary emails. The daily run also makes the automatic
 * backups that are due (workspaces turn them on in Settings → Backup).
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
  const started = Date.now();
  const results = await runScheduledSummaries(period);
  if (period !== "daily") return NextResponse.json({ period, results });
  // What the summaries left of the run, less a minute to spare; backups not reached wait for tomorrow.
  const backups = await runAutoBackups(new Date(), Math.max(30_000, 240_000 - (Date.now() - started)));
  return NextResponse.json({ period, results, backups });
}

export const GET = POST;
