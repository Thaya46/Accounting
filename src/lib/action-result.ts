import { formatDate } from "@/lib/dates";
import { ApiError } from "@/lib/errors";
import { reportProblem } from "@/lib/problems/report";

/** What a form's server action reports back; null before the first submit. */
export type ActionResult = { ok: boolean; message: string } | null;

/**
 * Runs a form action and turns its outcome into a message. Problems the user can
 * fix are thrown as ApiErrors and shown as written; anything else is logged, reported
 * to the Super Admin and shown as a general message, so a form never falls through to the crash page.
 * Call guards that redirect (requireWorkspace) before this, not inside it.
 */
export async function actionResult(run: () => Promise<string>): Promise<ActionResult> {
  try {
    return { ok: true, message: await run() };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, message: e.message };
    // Raised by the database trigger behind the accounting period lock.
    const cutoff = e instanceof Error ? /Posting period closed through (\d{4}-\d{2}-\d{2})/.exec(e.message)?.[1] : null;
    if (cutoff) return { ok: false, message: `The accounting period is closed through ${formatDate(cutoff)}. Use a later date, or ask an administrator to reopen the period in Workspace Settings.` };
    console.error("[action] Unhandled error", e);
    reportProblem({ source: "ACTION", error: e });
    return { ok: false, message: "Something went wrong and nothing was saved. Please try again." };
  }
}
