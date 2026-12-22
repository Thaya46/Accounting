import { apiWorkspace, badRequest, route } from "@/lib/api";
import { registrations } from "@/lib/accounting/gst-register";
import { gstr9Csv, gstr9Report } from "@/lib/accounting/gstr9";
import { gstr9cCsv, gstr9cReport } from "@/lib/accounting/gstr9c";

/** GSTR-9 for one registration and financial year, as one CSV of its tables. */
export const GET = route(async (req, { workspaceId }) => {
  await apiWorkspace(workspaceId, "DATA_EXPORT");
  const params = req.nextUrl.searchParams;
  const fy = Number(params.get("fy"));
  if (!Number.isInteger(fy) || fy < 2017 || fy > 2100) throw badRequest("Choose a financial year.");
  const registration = (await registrations(workspaceId)).find((r) => r.id === params.get("registration"));
  if (!registration) throw badRequest("Choose one of your GST registrations.");
  if (params.get("form") === "9c") {
    const c = await gstr9cReport(workspaceId, registration, fy);
    if (!c) throw badRequest("Composition registrations file GSTR-4, not GSTR-9C.");
    return new Response(gstr9cCsv(c.statement, registration.gstin, c.r9.label), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="gstr9c-${registration.gstin}-${c.r9.label}.csv"`, "cache-control": "private, no-store" },
    });
  }
  const report = await gstr9Report(workspaceId, registration, fy);
  if (!report) throw badRequest("Composition registrations file GSTR-4, not GSTR-9.");
  return new Response(gstr9Csv(report, registration.gstin), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="gstr9-${registration.gstin}-${report.label}.csv"`,
      "cache-control": "private, no-store",
    },
  });
});
