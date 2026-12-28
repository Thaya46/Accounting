import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { authorization, encodePath, OutsideStorageError, outsideStorage, placeOf, putOutside } from "@/lib/workspaces/outside-storage";

const setup = (over: Record<string, string> = {}) => {
  const all: Record<string, string> = { BACKUP_STORAGE_REGION: "ap-south-1", BACKUP_STORAGE_BUCKET: "acme-books", BACKUP_STORAGE_KEY_ID: "KEYID", BACKUP_STORAGE_SECRET: "s3cret", BACKUP_STORAGE_ENDPOINT: "", BACKUP_STORAGE_FOLDER: "bizacc", ...over };
  for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v);
};
afterEach(() => vi.unstubAllEnvs());

describe("signing requests (AWS Signature Version 4)", () => {
  // Amazon's own worked examples: "Signature Calculations for the Authorization Header", with its published sample key.
  const example = { region: "us-east-1", keyId: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const host = "examplebucket.s3.amazonaws.com", time = "20130524T000000Z";
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");

  it("matches the GET example", () => {
    const bodyHash = hash("");
    expect(authorization({ ...example, method: "GET", path: "/test.txt", bodyHash, headers: { Host: host, Range: "bytes=0-9", "x-amz-content-sha256": bodyHash, "x-amz-date": time } })).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("matches the PUT example, with a character that has to be escaped", () => {
    const bodyHash = hash("Welcome to Amazon S3.");
    expect(encodePath("/test$file.text")).toBe("/test%24file.text");
    expect(
      authorization({ ...example, method: "PUT", path: "/test$file.text", bodyHash, headers: { Host: host, Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-date": time, "x-amz-storage-class": "REDUCED_REDUNDANCY", "x-amz-content-sha256": bodyHash } }),
    ).toMatch(/Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/);
  });
});

describe("the storage settings", () => {
  it("is off until all four are set, and names what is missing once some are", () => {
    setup({ BACKUP_STORAGE_REGION: "", BACKUP_STORAGE_BUCKET: "", BACKUP_STORAGE_KEY_ID: "", BACKUP_STORAGE_SECRET: "" });
    expect(outsideStorage()).toEqual({ storage: null, missing: [], problem: null });
    setup({ BACKUP_STORAGE_SECRET: "", BACKUP_STORAGE_BUCKET: " " });
    expect(outsideStorage()).toEqual({ storage: null, missing: ["BACKUP_STORAGE_BUCKET", "BACKUP_STORAGE_SECRET"], problem: null });
  });

  it("uses Amazon's address for the region unless another service is given", () => {
    setup();
    expect(outsideStorage().storage).toMatchObject({ origin: "https://s3.ap-south-1.amazonaws.com", bucket: "acme-books", folder: "bizacc", place: "Mumbai, India" });
    setup({ BACKUP_STORAGE_REGION: "blr1", BACKUP_STORAGE_ENDPOINT: "https://blr1.digitaloceanspaces.com/", BACKUP_STORAGE_FOLDER: "/books//../daily copies/" });
    expect(outsideStorage().storage).toMatchObject({ origin: "https://blr1.digitaloceanspaces.com", folder: "books/daily-copies", place: "Bengaluru, India" });
    expect(placeOf("us-east-1")).toBeNull();
  });

  it("refuses an address that would send the files unprotected or somewhere odd", () => {
    for (const [value, says] of [["http://storage.example.com", /https/], ["https://s3.example.com/acme-books", /server's name/], ["not an address", /web address/]] as const) {
      setup({ BACKUP_STORAGE_ENDPOINT: value });
      expect(outsideStorage().problem).toMatch(says);
    }
    setup({ BACKUP_STORAGE_BUCKET: "https://acme/books" });
    expect(outsideStorage().problem).toMatch(/name only/);
  });
});

describe("saving a file", () => {
  let server: Server;
  let answers: { status: number; body?: string; location?: string }[] = [];
  const got: { method?: string; url?: string; headers: Record<string, unknown>; body: Buffer }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
        got.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(parts) });
        const a = answers.shift() ?? { status: 200 };
        res.writeHead(a.status, a.location ? { location: a.location } : {}).end(a.body ?? "");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  });
  afterAll(() => void server.close());
  beforeEach(() => {
    answers = [];
    got.length = 0;
    setup({ BACKUP_STORAGE_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  });
  const save = (body = "the books") => putOutside(outsideStorage().storage!, "ACME/2026/BIZACC ACME.bizacc", Buffer.from(body));
  const failure = (e: unknown) => e as OutsideStorageError;

  it("sends it signed with the checksum of exactly those bytes", async () => {
    expect(await save()).toBe("bizacc/ACME/2026/BIZACC ACME.bizacc");
    expect(got).toHaveLength(1);
    const [r] = got, hash = createHash("sha256").update("the books").digest("hex");
    expect([r.method, r.url, r.body.toString(), r.headers["x-amz-content-sha256"]]).toEqual(["PUT", "/acme-books/bizacc/ACME/2026/BIZACC%20ACME.bizacc", "the books", hash]);
    // The server can check the signature from what it received.
    const again = authorization({
      method: "PUT", path: "/acme-books/bizacc/ACME/2026/BIZACC ACME.bizacc", bodyHash: hash, region: "ap-south-1", keyId: "KEYID", secret: "s3cret",
      headers: { host: String(r.headers.host), "content-type": String(r.headers["content-type"]), "x-amz-content-sha256": hash, "x-amz-date": String(r.headers["x-amz-date"]) },
    });
    expect(r.headers.authorization).toBe(again);
    expect(JSON.stringify(r.headers)).not.toContain("s3cret");
  });

  it("says in plain words what is wrong with the settings, without trying again", async () => {
    for (const [status, code, says] of [
      [404, "NoSuchBucket", /no bucket called "acme-books"/], [403, "InvalidAccessKeyId", /BACKUP_STORAGE_KEY_ID/], [403, "SignatureDoesNotMatch", /BACKUP_STORAGE_SECRET/],
      [403, "AccessDenied", /s3:PutObject/], [400, "AuthorizationHeaderMalformed", /another region than ap-south-1/],
    ] as const) {
      got.length = 0;
      answers = [{ status, body: `<?xml version="1.0"?><Error><Code>${code}</Code><Message>x</Message></Error>` }];
      const e = failure(await save().catch((x) => x));
      expect([e.message, e.setup, got.length]).toEqual([expect.stringMatching(says), true, 1]);
    }
  });

  it("never follows a redirect with the file", async () => {
    answers = [{ status: 307, location: "https://elsewhere.example.com/" }];
    expect(failure(await save().catch((x) => x)).message).toMatch(/another region/);
    expect(got).toHaveLength(1);
  });

  it("tries once more when the storage is busy, then gives up", async () => {
    answers = [{ status: 503, body: "<Code>SlowDown</Code>" }];
    await expect(save()).resolves.toMatch(/bizacc$/);
    expect(got).toHaveLength(2);
    answers = [{ status: 503 }, { status: 500 }];
    const e = failure(await save().catch((x) => x));
    expect([e.message, e.setup]).toEqual(["The storage is busy or down (HTTP 500).", false]);
  });

  it("says so when nothing answers", async () => {
    setup({ BACKUP_STORAGE_ENDPOINT: "http://127.0.0.1:1" });
    expect(failure(await save().catch((x) => x)).message).toMatch(/can't be reached/);
  });
});
