import { apiWorkspace, badRequest, route } from "@/lib/api";
import { HALF_RE, msmeForm1, msmeForm1Csv } from "@/lib/accounting/msme";

/** MSME Form 1 data for one half-year: what is owed to micro and small suppliers for more than 45 days. */
export const GET = route(async (req, { workspaceId }) => {
  await apiWorkspace(workspaceId, "DATA_EXPORT");
  const half = req.nextUrl.searchParams.get("half") ?? "";
  if (!HALF_RE.test(half)) throw badRequest("Choose a half-year, like 2026-H1.");
  const form = await msmeForm1(workspaceId, half);
  return new Response(msmeForm1Csv(form), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="msme-form1-${half}.csv"`,
      "cache-control": "private, no-store",
    },
  });
});
