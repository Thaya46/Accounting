/** Milestone 25: the help beside each screen, and what is kept of a failure. */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HELP, helpTopic, mayRead, searchHelp, topicFor } from "@/lib/help/topics";
import { ALL_PERMISSIONS, SYSTEM_ROLES } from "@/lib/permissions";
import { cleanPath, describeProblem, isNoise, scrub, workspaceIn } from "@/lib/problems/describe";

const APP = join(process.cwd(), "src/app/w/[workspaceId]");
/** Is there a page for a path inside a workspace? `*` and ids stand for the [folder] of that level. */
function pageExists(path: string): boolean {
  let at = [APP];
  for (const part of path.split(/[?#]/)[0].split("/").filter(Boolean)) {
    at = at.flatMap((dir) => readdirSync(dir).filter((d) => (part === "*" ? d.startsWith("[") : d === part)).map((d) => join(dir, d)).filter((d) => statSync(d).isDirectory()));
  }
  return at.some((d) => existsSync(join(d, "page.tsx")));
}
const pages = (dir = APP, path = ""): string[] =>
  readdirSync(dir).flatMap((d) => (d === "page.tsx" ? [path] : statSync(join(dir, d)).isDirectory() ? pages(join(dir, d), `${path}/${d.startsWith("[") ? "*" : d}`) : []));

describe("help", () => {
  it("points only at pages, topics and permissions that exist", () => {
    expect(new Set(HELP.map((t) => t.id)).size).toBe(HELP.length);
    for (const t of HELP) {
      for (const p of [...t.paths, ...(t.href ? [t.href] : [])]) expect(pageExists(p), `${t.id}: ${p}`).toBe(true);
      for (const s of t.see ?? []) expect(helpTopic(s), `${t.id} → ${s}`).toBeDefined();
      for (const p of t.anyOf ?? []) expect(ALL_PERMISSIONS, t.id).toContain(p);
      for (const line of [t.about, ...(t.steps ?? []), ...(t.notes ?? [])]) expect(line.split("**").length % 2, `${t.id}: unpaired ** in “${line}”`).toBe(1);
    }
  });

  it("has something to say on every page of a workspace", () => {
    const without = pages().filter((p) => p && !["/help"].includes(p) && !topicFor(p.replace(/\*/g, "cmxofk0nq0011blwspphrfpdb")));
    expect(without).toEqual([]);
  });

  it("picks the most exact topic for a page", () => {
    expect(topicFor("/transactions/new?type=CONTRA")?.id).toBe("manual-entry");
    expect(topicFor("/transactions/cmxofk0nq0011blwspphrfpdb")?.id).not.toBe("manual-entry");
    expect(topicFor("/me/leave")?.id).not.toBe(topicFor("/me/claims")?.id);
    expect(topicFor("/nowhere")).toBeNull();
  });

  it("shows people only what they can use", () => {
    const readable = (role: string, employee = false) => HELP.filter((t) => mayRead(t, { permissions: SYSTEM_ROLES.find((r) => r.name === role)!.permissions, employee })).map((t) => t.id);
    const asha = { permissions: new Set<string>(), employee: true };
    expect(readable("Employee", true)).toContain(topicFor("/me/leave", asha)!.id);
    expect(readable("Employee", true)).not.toContain("billing");
    expect(readable("Employee")).not.toContain(topicFor("/me/leave", asha)!.id);
    expect(topicFor("/settings", asha)).toBeNull();
    expect(readable("Accountant")).toContain("billing");
    expect(readable("Accountant")).not.toContain("setup");
  });

  it("finds a topic by plain words, in any order, and nothing for nonsense", () => {
    expect(searchHelp(HELP, "how do I ask for leave")[0].id).toBe(topicFor("/me/leave")!.id);
    expect(searchHelp(HELP, "f5 key")[0].id).toBe("keys");
    expect(searchHelp(HELP, "password")[0].id).toBe("security");
    expect(searchHelp(HELP, "xyzzy")).toEqual([]);
    expect(searchHelp(HELP, "how to")).toBe(HELP);
  });
});

describe("what is kept of a failure", () => {
  it("takes out what belongs to people and businesses", () => {
    expect(scrub("Mail to asha.nair@home.co.in bounced")).toBe("Mail to [email] bounced");
    expect(scrub("GSTIN 33ABCDE1234F1Z5 and PAN ABCDE1234F")).toBe("GSTIN [number] and PAN [number]");
    expect(scrub("Account 001234567890, phone +91 98765 43210, paid 1,25,000.50")).not.toMatch(/\d{3}/);
    expect(scrub("Record cmxofk0nq0011blwspphrfpdb not found")).toBe("Record [id] not found");
    expect(scrub("Key (email)=(a b) already exists, Key (gstin, name)=(33X, Sri (Hari) Traders) too")).toBe("Key (email)=(…) already exists, Key (gstin, name)=(…) too");
    expect(scrub("GET https://x.test/a?token=abc failed")).toBe("GET https://x.test/a failed");
  });

  it("keeps the call and the reason of a database error, not the values", () => {
    const e = Object.assign(new Error("\nInvalid `prisma.account.create()` invocation:\n\n{\n  data: {\n    name: \"Secret Traders\",\n    openingBalance: 987654\n  }\n}\n\nUnique constraint failed on the fields: (`name`)"), { name: "PrismaClientKnownRequestError", code: "P2002" });
    const d = describeProblem({ source: "ACTION", error: e, path: "/w/cmxofk0nq0011blwspphrfpdb/accounts?q=Secret" });
    expect(d.message).toBe("account.create(): Unique constraint failed on the fields: (`name`)");
    expect(JSON.stringify(d)).not.toMatch(/Secret|987654/);
    expect(d.path).toBe("/w/cmxofk0nq0011blwspphrfpdb/accounts");
    expect(workspaceIn(d.path)).toBe("cmxofk0nq0011blwspphrfpdb");
  });

  it("counts the same failure as one, whichever business or voucher it is", () => {
    const fail = (n: string, path: string, source: "PAGE" | "API" = "PAGE") => describeProblem({ source, error: new TypeError(`Cannot read row ${n}`), path }).fingerprint;
    const a = fail("7", "/w/cmxofk0nq0011blwspphrfpdb/transactions/cmxzonhng000fblqktjivqyfy");
    expect(fail("12", "/w/cmxzonhng000fblqktjivqyfy/transactions/cmxofk0nq0011blwspphrfpdb")).toBe(a);
    expect(fail("7", "/w/cmxofk0nq0011blwspphrfpdb/accounts")).not.toBe(a);
    expect(fail("7", "/w/cmxofk0nq0011blwspphrfpdb/transactions/cmxzonhng000fblqktjivqyfy", "API")).not.toBe(a);
  });

  it("treats a database that doesn't answer as one problem everywhere", () => {
    const down = (path: string, message: string, code?: string) => describeProblem({ source: "PAGE", error: Object.assign(new Error(message), { code }), path });
    const a = down("/w/x/accounts", "Can't reach database server at `db.internal:5432`", "P1001"), b = down("/admin", "Timed out fetching a new connection from the connection pool", "P2024");
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.message).toMatch(/database/i);
    expect(b.message).toMatch(/^The database didn't answer/);
  });

  it("leaves out what nobody has to look into", () => {
    for (const e of [Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" }), Object.assign(new Error("x"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }), new DOMException("The user aborted a request.", "AbortError"), new Error("aborted"),
      new Error('Failed to find Server Action "abc". This request might be from an older or newer deployment.'), Object.assign(new Error("Loading chunk 12 failed"), { name: "ChunkLoadError" })]) expect(isNoise(e), e.message).toBe(true);
    expect(isNoise(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isNoise("a thrown string")).toBe(false);
  });

  it("copes with anything that can be thrown, and with odd addresses", () => {
    for (const e of [undefined, null, "text", 42, {}, { message: 5 }]) expect(describeProblem({ source: "API", error: e }).message.length).toBeGreaterThan(0);
    expect(describeProblem({ source: "JOB", error: new Error("boom"), doing: "Automatic backup" }).message).toBe("Automatic backup: boom");
    expect([cleanPath("http://["), cleanPath(null), cleanPath("https://site.test/print/w1/x?secret=1#y")]).toEqual([null, null, "/print/w1/x"]);
    expect([workspaceIn("/admin/settings"), workspaceIn("/api/w/w1/x"), workspaceIn("/print/w1/x"), workspaceIn(null)]).toEqual([null, "w1", "w1", null]);
  });

  it("leaves the server's own folders out of the trace", () => {
    const e = new Error("boom");
    e.stack = "Error: boom\n    at run (/var/task/.next/server/chunks/12.js:1:200)\n    at C:\\Users\\someone\\app\\src\\lib\\x.ts:4:2\n    at async g (D:\\Some One\\My App\\.next-check\\server\\page.js:1:89)";
    expect(describeProblem({ source: "API", error: e }).detail).toBe("Error\nat run (.next/server/chunks/12.js:1:200)\nat src/lib\\x.ts:4:2\nat async g (.next-check/server\\page.js:1:89)");
  });
});
