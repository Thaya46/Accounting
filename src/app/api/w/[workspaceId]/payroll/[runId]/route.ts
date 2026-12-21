import { apiWorkspace, badRequest, route } from "@/lib/api";
import { notFound } from "@/lib/errors";
import { payRunFile } from "@/lib/accounting/payroll";

/** A pay run's files: the PF return (ECR text file), the ESI contribution sheet and the salary register. */
export const GET = route(async (req, { workspaceId, runId }) => {
  const ctx = await apiWorkspace(workspaceId, "PAYROLL_MANAGE");
  const kind = req.nextUrl.searchParams.get("kind");
  if (kind !== "ecr" && kind !== "esi" && kind !== "register") throw badRequest("Unknown file.");
  const file = await payRunFile(ctx, runId, kind);
  if (!file) throw notFound("That pay run isn't in this workspace.");
  return new Response(file.body, {
    headers: { "content-type": file.type, "content-disposition": `attachment; filename="${file.name}"`, "cache-control": "private, no-store" },
  });
});
