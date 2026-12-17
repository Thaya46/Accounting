import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  session: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "s1", ...data })) },
  user: { update: vi.fn(async () => ({})) },
  platformSettings: { findUnique: vi.fn(async () => ({ sessionTtlHours: 12 })) },
}));
const cookieSet = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/env", () => ({ env: { cookieSecure: "auto", isProduction: false } }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1", "user-agent": "test-agent" }),
  cookies: async () => ({ set: cookieSet, get: () => undefined }),
}));

import { createSession } from "@/lib/auth/session";

describe("starting a session records the sign-in", () => {
  beforeEach(() => vi.clearAllMocks());

  it("saves the time and address on the user, whichever way they signed in", async () => {
    const before = Date.now();
    await createSession("user-1", { mfaVerified: false, activeWorkspaceId: "ws-1" });
    expect(db.user.update).toHaveBeenCalledTimes(1);
    const arg = (db.user.update.mock.calls[0] as unknown as [{ where: { id: string }; data: { lastLoginAt: Date; lastLoginIp: string } }])[0];
    expect(arg.where).toEqual({ id: "user-1" });
    expect(arg.data.lastLoginIp).toBe("203.0.113.9");
    expect(arg.data.lastLoginAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(cookieSet).toHaveBeenCalledTimes(1);
  });
});
