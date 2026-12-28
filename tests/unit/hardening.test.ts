import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod";
import { csvSafeCell } from "@/lib/export/formats";
import { clientIp } from "@/lib/security/agents";
import { contentSecurityPolicy } from "@/lib/security/csp";
import { MAX_JSON_BYTES, parseBody } from "@/lib/api";
import { checkSettings } from "@/lib/startup-checks";

const from = (h: Record<string, string>) => (name: string) => h[name] ?? null;

describe("the visitor's address", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("comes only from the trusted header once one is named", () => {
    vi.stubEnv("CLIENT_IP_HEADER", "do-connecting-ip");
    expect(clientIp(from({ "x-forwarded-for": "1.2.3.4", "do-connecting-ip": "203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(from({ "x-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4" }))).toBe("");
  });

  it("takes the entry the nearest proxy added when that header is a list", () => {
    vi.stubEnv("CLIENT_IP_HEADER", "X-Forwarded-For");
    expect(clientIp(from({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }))).toBe("203.0.113.9");
  });
});

describe("the content security policy", () => {
  it("allows only scripts with this request's nonce, and no framing", () => {
    const csp = contentSecurityPolicy("abc");
    const scripts = csp.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(scripts).toContain("'nonce-abc'");
    expect(scripts).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(csp).toContain("frame-ancestors 'none'");
  });
});

describe("settings at startup", () => {
  const good = { DATABASE_URL: "postgresql://x", APP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), APP_URL: "https://books.example", CLIENT_IP_HEADER: "do-connecting-ip" };

  it("accepts a complete set and refuses missing or short keys", () => {
    expect(checkSettings(good)).toEqual({ errors: [], warnings: [] });
    expect(checkSettings({ ...good, APP_ENCRYPTION_KEY: "" }).errors).toHaveLength(1);
    expect(checkSettings({ ...good, APP_ENCRYPTION_KEY: "c2hvcnQ=" }).errors).toHaveLength(1);
    expect(checkSettings({}).errors).toHaveLength(2);
  });

  it("warns about settings that are risky on a public site", () => {
    expect(checkSettings({ ...good, CLIENT_IP_HEADER: "", EMAIL_DEV_OUTBOX: "true", COOKIE_SECURE: "false" }).warnings).toHaveLength(3);
  });
});

describe("spreadsheet cells", () => {
  it("defuses formulas and leaves numbers alone", () => {
    expect(csvSafeCell("=HYPERLINK(\"http://x\")")).toMatch(/^'=/);
    expect(csvSafeCell("-1+cmd|' /C calc'!A0")).toMatch(/^'-/);
    expect(csvSafeCell("@SUM(A1)")).toMatch(/^'@/);
    for (const v of ["-1500.00", "-1,500.00", "+5", "Acme - Mumbai", "", 12, -3]) expect(csvSafeCell(v)).toBe(String(v));
    expect(csvSafeCell(null)).toBe("");
  });
});

describe("request bodies", () => {
  const post = (body: string) => new NextRequest("https://bizacc.example/api/x", { method: "POST", body });

  it("reads JSON and refuses what isn't, or is too long", async () => {
    const schema = z.object({ a: z.string() });
    expect(await parseBody(post('{"a":"₹"}'), schema)).toEqual({ a: "₹" });
    await expect(parseBody(post("{"), schema)).rejects.toMatchObject({ status: 400 });
    await expect(parseBody(post(JSON.stringify({ a: "x".repeat(MAX_JSON_BYTES) })), schema)).rejects.toMatchObject({ status: 413 });
  });
});
