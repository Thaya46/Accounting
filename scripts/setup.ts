/**
 * One-time local setup: start PostgreSQL (if bundled), apply migrations, seed.
 *   npm run setup
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { ensureLocalPostgres } from "./local-postgres";

async function main() {
  const testDb = process.env.TEST_DATABASE_URL ? new URL(process.env.TEST_DATABASE_URL).pathname.slice(1) : undefined;
  const pg = await ensureLocalPostgres(testDb ? [testDb] : []);
  try {
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { stdio: "inherit" });
    execFileSync(process.execPath, ["--import", "tsx", "prisma/seed.ts"], { stdio: "inherit" });
    console.log("Local database setup complete.");
  } finally {
    if (pg) await pg.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
