import { cache } from "react";
import { after } from "next/server";
import { headers } from "next/headers";
import { checkBotId } from "botid/server";
import { botMode, clientIp, ipAllowed } from "./agents";
import { botSettings, recordBlock } from "./settings";

export { AUTOMATION_MESSAGE, AUTOMATION_PATH } from "./agents";

type Bypass = "HUMAN" | "BAD-BOT" | "GOOD-BOT" | "ALLOWED";

/**
 * Vercel BotID's verdict on this request (a POST from a page that has BotID's
 * client script), as the Super Admin has set it: off, record only, or block.
 * BotID runs only on Vercel; elsewhere, and if Vercel's check itself fails, the
 * request is let through so a setup problem never locks people out.
 * BOTID_DEV_BYPASS=BAD-BOT simulates a bot in `next dev`.
 */
export const isAutomatedRequest = cache(async (): Promise<boolean> => {
  const devBypass = process.env.NODE_ENV !== "production" ? (process.env.BOTID_DEV_BYPASS as Bypass | undefined) : undefined;
  if (process.env.VERCEL !== "1" && !devBypass) return false;
  const settings = await botSettings();
  const h = await headers();
  const ip = clientIp((name) => h.get(name));
  const mode = ipAllowed(ip, settings.allowedIps) ? "OFF" : botMode(settings, "BOTID");
  if (mode === "OFF") return false;
  try {
    const verdict = await checkBotId({ advancedOptions: { checkLevel: "basic" }, developmentOptions: devBypass ? { bypass: devBypass } : undefined });
    if (verdict.isBot) {
      // The screen doesn't say why; the log and the Super Admin's list of blocks do, so a wrongly blocked person can be traced.
      let page = "an unknown page";
      try {
        page = new URL(h.get("referer") ?? "").pathname;
      } catch {}
      const kind = h.has("next-action") ? "server action" : "API call";
      const logOnly = mode === "LOG";
      console.warn(`[automation] ${logOnly ? "seen (log only)" : "blocked"} by BotID: ${kind} from ${page}`);
      const hit = { ip, check: "BOTID" as const, logOnly, reason: `BotID flagged a ${kind}`, path: page, userAgent: h.get("user-agent") ?? "" };
      try {
        after(() => recordBlock(hit));
      } catch {
        void recordBlock(hit);
      }
      return !logOnly;
    }
    return false;
  } catch (e) {
    console.error("[botid] The bot check could not run; letting the request through.", e);
    return false;
  }
});

/**
 * True when this request is a server action that BotID flags.
 *
 * Only requests with the `next-action` header count. When an action ends in
 * redirect(), Next.js fetches the new page itself and forwards the browser's
 * headers, the form's content-type included, but drops `next-action`. Checking
 * that internal fetch made BotID see Vercel's server, not the person, and banned
 * them. Forms posted before the page's JavaScript loads can't carry BotID's answer
 * either, so they aren't checked; the user-agent checks in middleware still apply.
 */
export const automatedAction = cache(async (): Promise<boolean> => {
  const h = await headers();
  return h.has("next-action") && (await isAutomatedRequest());
});
