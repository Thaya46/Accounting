import { Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError, type ZodTypeAny, type z } from "zod";
import type { PermissionKey } from "@/lib/permissions";
import { getAuth, requestMeta, type AuthUser } from "@/lib/auth/session";
import { loadWorkspaceContext, type WorkspaceContext } from "@/lib/auth/workspace";

import { ApiError, badRequest, forbidden } from "@/lib/errors";
import { reportProblem } from "@/lib/problems/report";
import { AUTOMATION_MESSAGE, isAutomatedRequest } from "@/lib/security/automation";

export { ApiError, badRequest, conflict, forbidden, notFound } from "@/lib/errors";

type RouteParams = { params: Promise<Record<string, string>> };
type Handler = (req: NextRequest, params: Record<string, string>) => Promise<Response>;

/**
 * Wraps a route handler: same-origin check for mutations, consistent JSON
 * errors, and Zod / Prisma error translation.
 */
export function route(handler: Handler) {
  return async (req: NextRequest, ctx: RouteParams) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        const origin = req.headers.get("origin");
        if (origin) {
          const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
          if (new URL(origin).host !== host) throw forbidden("Cross-origin request rejected");
        }
        if (await isAutomatedRequest()) throw new ApiError(403, AUTOMATION_MESSAGE, "AUTOMATION_DETECTED");
      }
      const params = (await ctx?.params) ?? {};
      return await handler(req, params);
    } catch (err) {
      return errorResponse(err, req.nextUrl.pathname);
    }
  };
}

export function errorResponse(err: unknown, path?: string) {
  if (err instanceof ApiError) {
    return NextResponse.json({ error: { code: err.code, message: err.message, details: err.details } }, { status: err.status });
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: err.issues[0]?.message ?? "Invalid input", details: err.flatten() } },
      { status: 422 },
    );
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      return NextResponse.json({ error: { code: "CONFLICT", message: "A record with these details already exists." } }, { status: 409 });
    }
    if (err.code === "P2025") {
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Record not found." } }, { status: 404 });
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  const cutoff = message.match(/Posting period closed through [0-9-]+/);
  if (cutoff) return NextResponse.json({ error: { code: "CLOSED_PERIOD", message: cutoff[0] } }, { status: 409 });
  if (/journal entry .* not balanced|append-only|immutable/i.test(message)) {
    // The database refused what our own code tried to write: nothing is wrong in the books, but the code is.
    reportProblem({ source: "API", error: err, path });
    return NextResponse.json({ error: { code: "INTEGRITY_ERROR", message } }, { status: 422 });
  }
  console.error("[api] Unhandled error", err);
  reportProblem({ source: "API", error: err, path });
  return NextResponse.json({ error: { code: "INTERNAL", message: "Something went wrong. Please try again." } }, { status: 500 });
}

export function json<T>(data: T, init?: number | ResponseInit) {
  return NextResponse.json(data, typeof init === "number" ? { status: init } : init);
}

/** Imports are the largest JSON sent, at a few MB. Anything longer is refused while it arrives, before it fills the server's memory. */
export const MAX_JSON_BYTES = 6 * 1024 * 1024;

async function readText(req: NextRequest): Promise<string> {
  const tooLarge = () => new ApiError(413, "The request is too large.", "TOO_LARGE");
  if (Number(req.headers.get("content-length")) > MAX_JSON_BYTES) throw tooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_JSON_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function parseBody<S extends ZodTypeAny>(req: NextRequest, schema: S): Promise<z.infer<S>> {
  const text = await readText(req);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw badRequest("Request body must be valid JSON");
  }
  return schema.parse(body);
}

export function parseQuery<S extends ZodTypeAny>(req: NextRequest, schema: S): z.infer<S> {
  return schema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
}

/** API auth: signed in, MFA step complete. */
export async function apiAuth(): Promise<{ user: AuthUser; sessionId: string }> {
  const auth = await getAuth();
  if (!auth) throw new ApiError(401, "Sign in required", "UNAUTHENTICATED");
  if (!auth.session.mfaVerified) throw new ApiError(403, "Multi-factor authentication required", "MFA_REQUIRED");
  return { user: auth.user, sessionId: auth.session.id };
}

export async function apiSuperAdmin() {
  const auth = await apiAuth();
  if (auth.user.platformRole !== "SUPER_ADMIN") throw forbidden();
  return auth;
}

/**
 * API workspace guard — enforces membership, workspace status and permission on
 * the server. Requests for a workspace the caller does not belong to get 403.
 */
export async function apiWorkspace(workspaceId: string, permission?: PermissionKey | PermissionKey[]): Promise<WorkspaceContext & { meta: { ip: string; userAgent: string } }> {
  const { user, sessionId } = await apiAuth();
  const result = await loadWorkspaceContext(user, workspaceId, sessionId);
  if (!result.ok) {
    throw result.error === "INACTIVE"
      ? forbidden("This workspace is not active")
      : result.error === "SUPPORT_NOT_OPEN"
        ? forbidden("Open this workspace for support from the Super Admin console first")
        : forbidden("Access denied");
  }
  const needed = permission ? (Array.isArray(permission) ? permission : [permission]) : [];
  if (needed.length && !needed.some((p) => result.ctx.permissions.has(p))) {
    throw forbidden(`Missing permission: ${needed.join(" or ")}`);
  }
  return { ...result.ctx, meta: await requestMeta() };
}

export function requirePermission(ctx: WorkspaceContext, permission: PermissionKey) {
  if (!ctx.permissions.has(permission)) throw forbidden(`Missing permission: ${permission}`);
}
