import type { Instrumentation } from "next";

/** Next.js calls this for every page, form or API answer that failed without being caught. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { reportProblemNow } = await import("@/lib/problems/report");
    await reportProblemNow({ source: context.routeType === "action" ? "ACTION" : context.routeType === "route" ? "API" : "PAGE", error, path: request.path });
  }
};
