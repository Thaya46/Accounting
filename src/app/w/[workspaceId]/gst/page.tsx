import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { registrations,periodRange } from "@/lib/accounting/gst-register";
import { states } from "@/lib/accounting/gst-india";
import { todayInTimeZone } from "@/lib/dates";
import { gstAction } from "./actions";

export default async function IndianGST({params,searchParams}:{params:Promise<{workspaceId:string}>;searchParams:Promise<{month?:string;error?:string}>}) {
  const {workspaceId:ws}=await params;
  const ctx=await requireWorkspace(ws,["REPORTS_VIEW","SETTINGS_MANAGE","DATA_EXPORT"]);
  const input=await searchParams, month=/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month??"")?input.month!:todayInTimeZone(ctx.workspace.timeZone).slice(0,7);
  const {start,end}=periodRange(month);
  const [regs,invoices]=await Promise.all([registrations(ws),prisma.$queryRaw<{id:string;invoice:string;description:string;gstin:string|null}[]>`
    SELECT t.id,coalesce(t."invoiceNumber",t.number::text) AS invoice,t.description,r.gstin FROM transactions t
    LEFT JOIN gst_b2b_invoices i ON i."transactionId"=t.id LEFT JOIN gst_registrations r ON r.id=i."registrationId"
    WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType"='SALES'
    AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end} ORDER BY t.date,t.number`]);
  const manage=ctx.permissions.has("SETTINGS_MANAGE"),save=gstAction.bind(null,ws,month);
  return <section className="max-w-4xl space-y-5 [&_form]:grid [&_form]:gap-3 [&_label]:grid [&_input]:border [&_select]:border [&_button]:w-fit [&_button]:rounded [&_button]:border [&_button]:px-3">
    <h1 className="text-2xl font-semibold">Indian GST registrations and exports</h1>
    <p>Prepare the regular domestic B2B invoice section of GSTR-1. Import each registration’s CSV into the GST Returns Offline Tool for validation.</p>
    {input.error && <p role="alert">{input.error}</p>}
    <form><label>Return month<input type="month" name="month" defaultValue={month} required/></label><button>View month</button></form>
    <h2 className="font-semibold">Registered entities and branches</h2>
    {regs.map(r=><p key={r.id}>{r.legalName} · {r.constitution} · {states[r.gstin.slice(0,2)]} · {r.gstin}
      {ctx.permissions.has("DATA_EXPORT") && invoices.some(i=>i.gstin===r.gstin) && <> · <a className="underline" href={`/api/w/${ws}/gst/b2b?month=${month}&registration=${r.id}`}>Download reviewed B2B invoices</a></>}</p>)}
    {manage && <details><summary>Add Indian registration</summary><form action={save}><input type="hidden" name="action" value="register"/>
      <label>Registered legal name<input name="legalName" required maxLength={160}/></label><label>Constitution of business<input name="constitution" placeholder="e.g. LLP, partnership, trust" required maxLength={120}/></label>
      <label>GSTIN<input name="gstin" required maxLength={15}/></label><button>Add registration</button></form></details>}
    <h2 className="font-semibold">Sales invoice review</h2>
    <p>{invoices.length} posted sales invoices this month · {invoices.filter(i=>!i.gstin).length} unclassified. Downloads include only invoices reviewed for the selected GSTIN. Complete other applicable return sections separately.</p>
    {manage && regs.length>0 && invoices.length>0 && <form action={save}><input type="hidden" name="action" value="classify"/>
      <label>Invoice<select name="invoice">{invoices.map(i=><option key={i.id} value={i.id}>{i.invoice} · {i.description} · {i.gstin||"Unclassified"}</option>)}</select></label>
      <label>Supplier registration<select name="registration">{regs.map(r=><option key={r.id} value={r.id}>{r.legalName} · {r.gstin}</option>)}</select></label>
      <label>Recipient GSTIN<input name="recipient" required maxLength={15}/></label><label>Recipient legal name<input name="name" required maxLength={160}/></label>
      <label>Place of supply<select name="place" required defaultValue=""><option value="">Select state or territory</option>{Object.entries(states).sort(([a],[b])=>a.localeCompare(b)).map(([k,n])=><option key={k} value={k}>{k} · {n}</option>)}</select></label>
      <label><span><input type="checkbox" name="confirmed" required/> I confirm this is a regular, single-rate domestic B2B sale with no reverse charge, cess, e-commerce operator, differential rate, SEZ or deemed export treatment.</span></label><button>Save invoice classification</button></form>}
  </section>;
}
