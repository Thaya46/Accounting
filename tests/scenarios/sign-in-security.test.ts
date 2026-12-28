/** Sign-in limits that must hold against someone who guesses, on a fresh PostgreSQL database. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createTestDatabase } from "./test-db";

const web = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "vitest", "x-forwarded-for": "203.0.113.5" }),
  cookies: async () => ({
    get: (n: string) => (web.cookies.has(n) ? { value: web.cookies.get(n)! } : undefined),
    set: (n: string, v: string) => void web.cookies.set(n, v),
    delete: (n: string) => void web.cookies.delete(n),
  }),
}));

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let login: typeof import("@/app/api/auth/login/route").POST;
let verify: typeof import("@/app/api/auth/mfa/verify/route").POST;
let flows: typeof import("@/lib/auth/flows");
const PASSWORD = "Right!Password1";
const post = (body: unknown) => new NextRequest("https://bizacc.example/api/auth", { method: "POST", body: JSON.stringify(body) });
const params = { params: Promise.resolve({}) };
const signIn = (email: string, password: string) => login(post({ email, password }), params);

beforeAll(async () => {
  db = await createTestDatabase();
  prisma = (await import("@/lib/db")).prisma;
  login = (await import("@/app/api/auth/login/route")).POST;
  verify = (await import("@/app/api/auth/mfa/verify/route")).POST;
  flows = await import("@/lib/auth/flows");
  const { hashPassword } = await import("@/lib/auth/password");
  const { encrypt } = await import("@/lib/auth/crypto");
  const { generateTotpSecret } = await import("@/lib/auth/totp");
  const passwordHash = await hashPassword(PASSWORD);
  await prisma.platformSettings.create({ data: {} });
  for (const name of ["lock", "mfa"]) await prisma.user.create({ data: { email: `${name}@sec.test`, name, passwordHash, status: "ACTIVE" } });
  const mfa = await prisma.user.findUniqueOrThrow({ where: { email: "mfa@sec.test" } });
  await prisma.mfaCredential.create({ data: { userId: mfa.id, secretEncrypted: encrypt(generateTotpSecret()), enabledAt: new Date() } });
}, 180_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

describe("signing in", () => {
  it("locks after five wrong passwords and answers exactly as for an unknown address", async () => {
    const unknown = await signIn("nobody@sec.test", "Wrong!Password1");
    for (let i = 0; i < 5; i++) expect((await signIn("lock@sec.test", "Wrong!Password1")).status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: "lock@sec.test" } })).lockedUntil).not.toBeNull();
    const locked = await signIn("lock@sec.test", PASSWORD);
    expect([locked.status, await locked.json()]).toEqual([unknown.status, await unknown.json()]);
  });

  it("limits authenticator guesses for the person, however many sessions are started", async () => {
    const seen: number[] = [];
    for (let s = 0; s < 4; s++) {
      expect((await signIn("mfa@sec.test", PASSWORD)).status).toBe(200);
      for (let i = 0; i < 5; i++) seen.push((await verify(post({ code: "abcdef" }), params)).status);
    }
    expect(seen.slice(0, 15).every((c) => c === 401)).toBe(true);
    expect(seen.slice(15).every((c) => c === 429)).toBe(true);
  });

  it("lets only one of two requests use the same authenticator code", async () => {
    const cred = await prisma.mfaCredential.findFirstOrThrow();
    const used = await Promise.all([flows.claimTotpStep(cred.id, 1000), flows.claimTotpStep(cred.id, 1000)]);
    expect(used.filter(Boolean)).toHaveLength(1);
    expect(await flows.claimTotpStep(cred.id, 999)).toBe(false);
  });
});
