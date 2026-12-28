/**
 * Settings checked once when the production server starts. A missing secret stops the start, so a bad
 * deployment never goes live; anything merely risky is logged.
 */
type Env = Record<string, string | undefined>;

export function checkSettings(env: Env): { errors: string[]; warnings: string[] } {
  const get = (name: string) => (env[name] ?? "").trim();
  const errors: string[] = [], warnings: string[] = [];
  if (!get("DATABASE_URL")) errors.push("DATABASE_URL is not set.");
  const key = get("APP_ENCRYPTION_KEY");
  if (!key) errors.push("APP_ENCRYPTION_KEY is not set.");
  else if (Buffer.from(key, "base64").length !== 32) errors.push("APP_ENCRYPTION_KEY must be 32 random bytes in base64.");

  const appUrl = get("APP_URL");
  if (!appUrl && !get("VERCEL_PROJECT_PRODUCTION_URL")) warnings.push("APP_URL is not set: links in emails will point to http://localhost:3000.");
  const hosted = appUrl.startsWith("https://");
  if (hosted) {
    if (get("EMAIL_DEV_OUTBOX") === "true") warnings.push("EMAIL_DEV_OUTBOX is true: undelivered emails, with their one-time links, are kept in the database. Set it to false.");
    if (get("COOKIE_SECURE").toLowerCase() === "false") warnings.push("COOKIE_SECURE is false: session cookies can be sent over plain http.");
    if (!get("CLIENT_IP_HEADER") && !get("VERCEL")) warnings.push("CLIENT_IP_HEADER is not set: visitors could fake their address and get round sign-in limits. On DigitalOcean App Platform set it to do-connecting-ip; behind your own nginx, x-real-ip.");
    const cron = get("CRON_SECRET");
    if (cron && cron.length < 24) warnings.push("CRON_SECRET is short. Use at least 32 random characters.");
  }
  return { errors, warnings };
}

export function runStartupChecks(env: Env = process.env) {
  const { errors, warnings } = checkSettings(env);
  for (const w of warnings) console.warn(`[startup] ${w}`);
  if (errors.length) throw new Error(`BIZACC can't start: ${errors.join(" ")}`);
}
