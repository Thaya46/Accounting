import { apiWorkspace, badRequest, route } from "@/lib/api";
import { notFound } from "@/lib/errors";
import { attendanceCsv } from "@/lib/accounting/attendance";
import { bonusCsv } from "@/lib/accounting/benefits";

/** The month's attendance sheet or a year's bonus register, as CSV. */
export const GET = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "PAYROLL_MANAGE");
  const q = req.nextUrl.searchParams;
  const kind = q.get("kind");
  if (kind !== "attendance" && kind !== "bonus") throw badRequest("Unknown file.");
  const file = kind === "attendance" ? await attendanceCsv(ctx, q.get("month") ?? "") : await bonusCsv(ctx, q.get("id") ?? "");
  if (!file) throw notFound("That bonus isn't in this workspace.");
  return new Response(file.body, { headers: { "content-type": file.type, "content-disposition": `attachment; filename="${file.name}"`, "cache-control": "private, no-store" } });
});
