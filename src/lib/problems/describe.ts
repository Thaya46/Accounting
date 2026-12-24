/** Turning an error into something safe to keep and to email: no names, amounts, addresses or numbers from the books. */
import { createHash } from "node:crypto";

export const PROBLEM_SOURCES = ["PAGE", "ACTION", "API", "BROWSER", "JOB", "EMAIL"] as const;
export type ProblemSource = (typeof PROBLEM_SOURCES)[number];

/** What failed, in words. */
export const PROBLEM_WHAT: Record<ProblemSource, string> = {
  PAGE: "A page couldn't be loaded",
  ACTION: "Something couldn't be saved",
  API: "A request failed",
  BROWSER: "A page broke in the browser",
  JOB: "Work in the background failed",
  EMAIL: "An email couldn't be sent",
};

type ErrorLike = { name?: unknown; message?: unknown; stack?: unknown; code?: unknown; digest?: unknown };
const like = (e: unknown): ErrorLike => (e && typeof e === "object" ? (e as ErrorLike) : { message: String(e) });
const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Failures nobody has to look into: redirects, people closing the page mid-load, and tabs left open over an update. */
export function isNoise(error: unknown): boolean {
  const e = like(error), message = text(e.message), name = text(e.name);
  if (/^(NEXT_|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING)/.test(text(e.digest))) return true;
  if (/^(AbortError|ResponseAborted|ChunkLoadError)$/.test(name) || text(e.code) === "ECONNRESET") return true;
  return /^(aborted|The operation was aborted|This operation was aborted|The user aborted a request|Load failed|Failed to fetch|NetworkError)|Failed to find Server Action|Loading (CSS )?chunk|dynamically imported module/i.test(message);
}

/** Takes out what could belong to a person or a business. */
export function scrub(message: string): string {
  return message
    .replace(/[^\s@<>()"'=,]+@[^\s@<>()"',]+\.[a-z]{2,}/gi, "[email]")
    .replace(/=\((?:[^()]|\([^()]*\))*\)/g, "=(…)")
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]{3}\b|\b[A-Z]{5}\d{4}[A-Z]\b/g, "[number]")
    .replace(/\b(?:c[a-z0-9]{20,}|[0-9a-f]{8}-[0-9a-f-]{27,})\b/gi, "[id]")
    .replace(/(https?:\/\/[^\s?]+)\?\S+/g, "$1")
    .replace(/\d[\d,. -]{4,}\d/g, "[number]")
    .replace(/[\u0000-\u001f\s]+/g, " ")
    .trim();
}

/** Prisma prints the whole call with its values. Keep which call it was, and the reason at the end. */
function shortMessage(raw: string): string {
  const call = /Invalid `(?:prisma|tx|db)?\.?([\w$.]+\(\))` invocation/.exec(raw)?.[1];
  if (!call) return raw;
  const reason = raw.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean).at(-1) ?? "";
  return `${call}: ${reason.startsWith("Invalid `") ? "failed" : reason}`;
}

const isId = (part: string) => /^(c[a-z0-9]{20,}|[0-9a-f-]{32,}|\d+)$/i.test(part);
/** Only the path of an address, without what was asked for in it. */
export function cleanPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return new URL(raw, "http://x").pathname.slice(0, 200);
  } catch {
    return null;
  }
}
export const pathPattern = (path: string | null) => (path ?? "").split("/").map((p) => (isId(p) ? "*" : p)).join("/");
export const workspaceIn = (path: string | null) => /^\/(?:api\/w|print|w)\/([^/]+)/.exec(path ?? "")?.[1] ?? null;

/** The database being out of reach shows up everywhere at once: that is one problem, not one for each page. */
const DATABASE = /^P(1001|1002|1008|1017|2024)$|Can't reach database server|Timed out fetching a new connection|too many (connections|clients)|Connection terminated|server closed the connection/i;

export type DescribedProblem = { fingerprint: string; source: ProblemSource; message: string; detail: string | null; path: string | null; digest: string | null };

export function describeProblem(input: { source: ProblemSource; error: unknown; doing?: string; path?: string | null }): DescribedProblem {
  const e = like(input.error);
  const name = text(e.name), code = text(e.code), raw = text(e.message) || "No message was given";
  const message = `${input.doing ? `${input.doing}: ` : ""}${scrub(shortMessage(raw)) || "no message was given"}`.slice(0, 500);
  const path = cleanPath(input.path);
  const frames = text(e.stack).split("\n").filter((l) => /^\s*at |@.*:\d+/.test(l)).slice(0, 14).map((l) => scrubFrame(l));
  const database = DATABASE.test(code) || DATABASE.test(raw);
  const parts = database ? ["database"] : [input.source, name, code, message.replace(/\d+/g, "#"), pathPattern(path)];
  return {
    fingerprint: createHash("sha256").update(parts.join("|")).digest("hex"),
    source: input.source,
    message: database && !/database/i.test(message) ? `The database didn't answer. ${message}`.slice(0, 500) : message,
    detail: [[name, code].filter(Boolean).join(" "), ...frames].filter(Boolean).join("\n").slice(0, 3000) || null,
    path,
    digest: text(e.digest).slice(0, 64) || null,
  };
}
/** A line of the trace: where in the code, without the folder it runs in or the query of a script address. */
const scrubFrame = (line: string) => line.trim().replace(/\?[^\s:)]*/g, "").replace(/(?:file:\/\/)?(?:[A-Za-z]:)?[\\/][^()]*?[\\/](\.next[^\\/()]*|src|node_modules)[\\/]/g, "$1/").slice(0, 240);
