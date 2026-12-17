import { apiWorkspace, badRequest, route } from "@/lib/api";
import { hsnCsv } from "@/lib/accounting/gst-india";
import { hsnRows } from "@/lib/accounting/gst-register";

/** GSTR-1 table 12 (HSN summary) for one month, optionally for one GSTIN. */
export const GET = route(async (req, { workspaceId }) => {
  await apiWorkspace(workspaceId, "DATA_EXPORT");
  const month = req.nextUrl.searchParams.get("month") ?? "";
  const registration = req.nextUrl.searchParams.get("registration") || null;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest("Invalid reporting month.");
  const rows = await hsnRows(workspaceId, month, registration);
  if (!rows.length) throw badRequest("No posted sales invoices with items in this month.");
  let csv: string;
  try {
    csv = hsnCsv(rows);
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : "Check the HSN codes.");
  }
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="hsn-summary-${month}.csv"`, "cache-control": "private, no-store" },
  });
});
