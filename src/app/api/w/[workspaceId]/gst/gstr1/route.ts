import { apiWorkspace, badRequest, route } from "@/lib/api";
import { gstr1Report } from "@/lib/accounting/gst-register";
import { gstr1Json, isGstr1Section, sectionCsv } from "@/lib/accounting/gstr1";

/** One GSTR-1 section for one registration and month as an Offline Tool CSV file, or the whole return as portal JSON (section=json). */
export const GET = route(async (req, { workspaceId }) => {
  await apiWorkspace(workspaceId, "DATA_EXPORT");
  const params = req.nextUrl.searchParams;
  const month = params.get("month") ?? "";
  const section = params.get("section") ?? "";
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest("Invalid reporting month.");
  if (section !== "json" && !isGstr1Section(section)) throw badRequest("Unknown GSTR-1 section.");
  const data = await gstr1Report(workspaceId, params.get("registration") ?? "", month);
  if (!data) throw badRequest("Choose one of your GST registrations.");
  if (section === "json") {
    let body: unknown;
    try {
      body = gstr1Json(data.report, data.registration.gstin, month);
    } catch (e) {
      throw badRequest(e instanceof Error ? e.message : "Check the month's documents.");
    }
    return new Response(JSON.stringify(body), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="GSTR1-${data.registration.gstin}-${month.slice(5, 7)}${month.slice(0, 4)}.json"`,
        "cache-control": "private, no-store",
      },
    });
  }
  let csv: string;
  try {
    csv = sectionCsv(data.report, section as Parameters<typeof sectionCsv>[1]);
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
