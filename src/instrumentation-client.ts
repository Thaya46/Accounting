import { initBotId } from "botid/client/core";

// Vercel BotID: every same-origin request that changes something (API calls and
// server actions alike) carries BotID's challenge answer for the server to check.
// It runs only in Vercel builds (and does nothing in `next dev`). The check level must match the server's.
if (process.env.NEXT_PUBLIC_BOTID === "on") {
  initBotId({
    protect: ["POST", "PUT", "PATCH", "DELETE"].map((method) => ({ path: "/*", method, advancedOptions: { checkLevel: "basic" as const } })),
  });
}
