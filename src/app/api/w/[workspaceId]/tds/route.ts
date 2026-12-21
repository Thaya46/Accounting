import { apiWorkspace, badRequest, route } from "@/lib/api";
import { todayInTimeZone } from "@/lib/dates";
import { returnCsv } from "@/lib/accounting/tds";
import { isQuarter } from "@/lib/accounting/tds-rules";

const KIND = { TDS: "TDS", TCS: "TCS", CUSTOMER: "TDS_BY_CUSTOMER" } as const;
const FILE = { TDS: "form-140-tds", TCS: "form-143-tcs", CUSTOMER: "tds-by-customers" } as const;

/** One quarter's TDS or TCS rows, for the return preparation utility, or customers' TDS to match with Form 26AS. */
export const GET = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_EXPORT");
  const params = req.nextUrl.searchParams;
  const kind = params.get("kind") ?? "TDS";
  const quarter = params.get("q") ?? "";
  if (!(kind in KIND)) throw badRequest("Unknown kind.");
  if (!isQuarter(quarter)) throw badRequest("Choose a quarter, like 2026-Q3.");
  const key = kind as keyof typeof KIND;
  const csv = await returnCsv(workspaceId, KIND[key], quarter, todayInTimeZone(ctx.workspace.timeZone));
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${FILE[key]}-${quarter}.csv"`,
      "cache-control": "private, no-store",
    },
  });
});
