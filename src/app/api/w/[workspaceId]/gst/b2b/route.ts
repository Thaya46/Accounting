import { apiWorkspace,badRequest,route } from "@/lib/api";
import { b2bCsv } from "@/lib/accounting/gst-india";
import { exportRows } from "@/lib/accounting/gst-register";

export const GET=route(async(req,{workspaceId})=>{
  await apiWorkspace(workspaceId,"DATA_EXPORT");
  const month=req.nextUrl.searchParams.get("month")??"",reg=req.nextUrl.searchParams.get("registration")??"";
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw badRequest("Invalid reporting month.");
  const rows=await exportRows(workspaceId,reg,month);
  if(!rows.length) throw badRequest("No reviewed regular B2B invoices for this registration and month.");
  let csv:string;
  try {csv=b2bCsv(rows);} catch(e) {throw badRequest(e instanceof Error?e.message:"Check invoice details.");}
  return new Response(csv,{headers:{"content-type":"text/csv; charset=utf-8","content-disposition":`attachment; filename="b2b-${rows[0].supplier}-${month}.csv"`,"cache-control":"private, no-store"}});
});
