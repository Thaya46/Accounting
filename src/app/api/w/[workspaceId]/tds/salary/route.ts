import { apiWorkspace, badRequest, route } from "@/lib/api";
import { annexureCsv, challanCsv, deducteeCsv, salaryQuarter } from "@/lib/accounting/salary-tds";
import { isQuarter } from "@/lib/accounting/tds-rules";

const FILES = ["challans", "deductees", "annexure"] as const;

/** Form 138 (was 24Q) data for one quarter: the challans, Annexure I, and in Q4 Annexure II. */
export const GET = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "PAYROLL_MANAGE");
  const params = req.nextUrl.searchParams;
  const quarter = params.get("q") ?? "";
  const file = params.get("file") ?? "deductees";
  if (!isQuarter(quarter)) throw badRequest("Choose a quarter, like 2026-Q3.");
  if (!(FILES as readonly string[]).includes(file)) throw badRequest("Unknown file.");
  if (file === "annexure" && !quarter.endsWith("Q4")) throw badRequest("Annexure II goes with the Q4 return only.");
  const csv = file === "annexure" ? await annexureCsv(ctx, Number(quarter.slice(0, 4)))
    : file === "challans" ? challanCsv(await salaryQuarter(ctx, quarter))
    : deducteeCsv(await salaryQuarter(ctx, quarter));
  const name = { challans: "challans", deductees: "annexure-1", annexure: "annexure-2" }[file as (typeof FILES)[number]];
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="form-138-${name}-${quarter}.csv"`,
      "cache-control": "private, no-store",
    },
  });
});
