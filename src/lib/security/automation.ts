import { cache } from "react";
import { headers } from "next/headers";
import { checkBotId } from "botid/server";

export { AUTOMATION_MESSAGE, AUTOMATION_PATH } from "./agents";

type Bypass = "HUMAN" | "BAD-BOT" | "GOOD-BOT" | "ALLOWED";

/**
 * Vercel BotID's verdict on this request (a POST from a page that has BotID's
 * client script). BotID runs only on Vercel; elsewhere, and if Vercel's check
 * itself fails, the request is let through so a setup problem never locks people out.
 * BOTID_DEV_BYPASS=BAD-BOT simulates a bot in `next dev`.
 */
export const isAutomatedRequest = cache(async (): Promise<boolean> => {
  const devBypass = process.env.NODE_ENV !== "production" ? (process.env.BOTID_DEV_BYPASS as Bypass | undefined) : undefined;
  if (process.env.VERCEL !== "1" && !devBypass) return false;
  try {
    const verdict = await checkBotId({ advancedOptions: { checkLevel: "basic" }, developmentOptions: devBypass ? { bypass: devBypass } : undefined });
    if (verdict.isBot) {
      // The screen doesn't say why; the log does, so a wrongly blocked person can be traced.
      const h = await headers();
      let page = "an unknown page";
      try {
        page = new URL(h.get("referer") ?? "").pathname;
      } catch {}
      console.warn(`[automation] blocked by BotID: ${h.has("next-action") ? "server action" : "API call"} from ${page}`);
    }
    return verdict.isBot;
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
