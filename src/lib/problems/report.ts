/**
 * Where failures are handed in. It stays small on purpose: forms and API answers import it everywhere, so the
 * database and email parts are only loaded when something has really failed.
 */
import { later } from "@/lib/later";
import { cleanPath, isNoise, workspaceIn, type ProblemSource } from "./describe";

/** `doing`: what was being done, for work no page shows, e.g. "Automatic backup". */
export type ProblemReport = { source: ProblemSource; error: unknown; doing?: string; path?: string | null; workspaceId?: string | null; userId?: string | null };

/** On the real site only: a mistake made while developing must not land in the live list or in anyone's inbox. */
export const problemReportsOn = () => process.env.NODE_ENV === "production" || process.env.PROBLEM_REPORTS === "on";

/** Records a failure once the answer has been sent. It never throws and nobody waits for it. */
export function reportProblem(p: ProblemReport): void {
  if (!problemReportsOn() || isNoise(p.error)) return;
  later(() => keep(p), { quiet: true });
}

/** The same, for callers that must wait for it, such as the hook Next.js calls when a page fails. */
export async function reportProblemNow(p: ProblemReport): Promise<void> {
  if (!problemReportsOn() || isNoise(p.error)) return;
  await keep(p).catch((e) => console.error("[problems] Could not record a problem", e));
}

async function keep(p: ProblemReport) {
  const [{ recordProblem }, from] = await Promise.all([import("./store"), request(p)]);
  const path = cleanPath(p.path ?? from.path);
  await recordProblem({ ...p, path, workspaceId: p.workspaceId ?? workspaceIn(path), userId: p.userId ?? from.userId });
}

/** The page a form was on and who sent it, where the request can still be read. */
async function request(p: ProblemReport): Promise<{ path: string | null; userId: string | null }> {
  if (p.source !== "ACTION" && p.source !== "API") return { path: null, userId: null };
  try {
    const [{ headers }, { getAuth }] = await Promise.all([import("next/headers"), import("@/lib/auth/session")]);
    const path = p.path ?? (await headers()).get("referer");
    return { path, userId: p.userId ?? (await getAuth().catch(() => null))?.user.id ?? null };
  } catch {
    return { path: null, userId: null };
  }
}
