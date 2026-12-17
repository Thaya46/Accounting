import { apiWorkspace, badRequest, route } from "@/lib/api";
import { gstr1Report } from "@/lib/accounting/gst-register";
import { isGstr1Section, sectionCsv } from "@/lib/accounting/gstr1";

/** One GSTR-1 section for one registration and month, as an Offline Tool CSV file. */
export const GET = route(async (req, { workspaceId }) => {
  await apiWorkspace(workspaceId, "DATA_EXPORT");
  const params = req.nextUrl.searchParams;
  const month = params.get("month") ?? "";
  const section = params.get("section") ?? "";
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest("Invalid reporting month.");
  if (!isGstr1Section(section)) throw badRequest("Unknown GSTR-1 section.");
  const data = await gstr1Report(workspaceId, params.get("registration") ?? "", month);
  if (!data) throw badRequest("Choose one of your GST registrations.");
  let csv: string;
  try {
    csv = sectionCsv(data.report, section);
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : "Check the documents in this section.");
  }
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${section}-${data.registration.gstin}-${month}.csv"`,
      "cache-control": "private, no-store",
    },
  });
});
