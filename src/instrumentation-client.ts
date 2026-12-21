import { initBotId } from "botid/client/core";

// Vercel BotID: every same-origin request that changes something (API calls and
// server actions alike) carries BotID's challenge answer for the server to check.
// It runs only in Vercel builds (and does nothing in `next dev`). No check level is
// set here or on the server, so Vercel's Firewall setting (Basic or Deep Analysis) decides.
if (process.env.NEXT_PUBLIC_BOTID === "on") {
  initBotId({ protect: ["POST", "PUT", "PATCH", "DELETE"].map((method) => ({ path: "/*", method })) });
}
