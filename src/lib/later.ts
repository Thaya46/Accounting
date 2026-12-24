import { after } from "next/server";

/**
 * Runs something once the page or answer has been sent, such as an email nobody needs to wait for.
 * Outside a request (scripts, tests) it runs at once. A failure is logged and reported to the Super Admin,
 * never passed on. `quiet` only logs it: for the reporting itself.
 */
export function later(work: () => Promise<unknown>, { quiet = false } = {}): void {
  const safely = () =>
    work().catch(async (e) => {
      console.error("[later] Work after the answer failed", e);
      if (!quiet) await import("@/lib/problems/report").then((m) => m.reportProblemNow({ source: "JOB", error: e }));
    });
  try {
    after(safely);
  } catch {
    void safely();
  }
}
