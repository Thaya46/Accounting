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
    // No check level is forced: Basic by default, Deep Analysis once it is turned on in Vercel's Firewall settings.
    const verdict = await checkBotId({ developmentOptions: devBypass ? { bypass: devBypass } : undefined });
    return verdict.isBot;
  } catch (e) {
    console.error("[botid] The bot check could not run; letting the request through.", e);
    return false;
  }
});

/** True when this request is a server action (JavaScript or plain form post) that BotID flags. */
export const automatedAction = cache(async (): Promise<boolean> => {
  const h = await headers();
  const isAction = h.has("next-action") || /multipart\/form-data|application\/x-www-form-urlencoded/i.test(h.get("content-type") ?? "");
  return isAction && (await isAutomatedRequest());
});
