import { z } from "zod";
import { apiAuth, json, parseBody, route } from "@/lib/api";
import { rateLimit } from "@/lib/auth/rate-limit";
import { reportProblem } from "@/lib/problems/report";

const schema = z.object({ name: z.string().max(100).default("Error"), message: z.string().max(2000), stack: z.string().max(8000).default(""), path: z.string().max(500) });

/** POST /api/problems: a page that broke in a signed-in person's browser. */
export const POST = route(async (req) => {
  const { user } = await apiAuth();
  const { path, ...error } = await parseBody(req, schema);
  // Past the limit it is simply not recorded: the person has enough trouble already.
  if ((await rateLimit(`problem:${user.id}`, 10, 600)).allowed) reportProblem({ source: "BROWSER", error, path, userId: user.id });
  return json({ ok: true });
});
