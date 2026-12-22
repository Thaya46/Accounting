import { beforeAll, describe, expect, it } from "vitest";
import { readShareToken, shareToken } from "@/lib/share-links";

beforeAll(() => {
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
});

describe("share links", () => {
  const now = Date.UTC(2026, 11, 22);

  it("reads back what it was made for, for 90 days", () => {
    const t = shareToken("i", "ws1", "txn1", now);
    expect(readShareToken(t, now)).toMatchObject({ kind: "i", workspaceId: "ws1", transactionId: "txn1" });
    expect(readShareToken(t, now + 89 * 86_400_000)).not.toBeNull();
    expect(readShareToken(t, now + 91 * 86_400_000)).toBeNull();
  });

  it("refuses a link that was changed in any way", () => {
    const t = shareToken("i", "ws1", "txn1", now);
    const [body, sig] = t.split(".");
    const swap = (from: string, to: string) => Buffer.from(Buffer.from(body, "base64url").toString().replace(from, to)).toString("base64url");
    expect(readShareToken(`${swap("txn1", "txn2")}.${sig}`, now)).toBeNull();
    expect(readShareToken(`${swap("i.", "v.")}.${sig}`, now)).toBeNull();
    expect(readShareToken(`${body}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`, now)).toBeNull();
    expect(readShareToken(`${body}`, now)).toBeNull();
    expect(readShareToken(`${t}.extra`, now)).toBeNull();
  });

  it("depends on the app's key", () => {
    const t = shareToken("v", "ws1", "txn1", now);
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
    expect(readShareToken(t, now)).toBeNull();
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    expect(readShareToken(t, now)).not.toBeNull();
  });
});
