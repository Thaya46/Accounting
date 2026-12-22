import { dec, money2 } from "@/lib/money";
import { isService, UQC } from "./invoice-math";

export const states:Record<string,string>={
  "01":"Jammu and Kashmir","02":"Himachal Pradesh","03":"Punjab","04":"Chandigarh","05":"Uttarakhand",
  "06":"Haryana","07":"Delhi","08":"Rajasthan","09":"Uttar Pradesh","10":"Bihar","11":"Sikkim",
  "12":"Arunachal Pradesh","13":"Nagaland","14":"Manipur","15":"Mizoram","16":"Tripura","17":"Meghalaya",
  "18":"Assam","19":"West Bengal","20":"Jharkhand","21":"Odisha","22":"Chhattisgarh","23":"Madhya Pradesh",
  "24":"Gujarat","26":"Dadra and Nagar Haveli and Daman and Diu","27":"Maharashtra","29":"Karnataka",
  "30":"Goa","31":"Lakshadweep","32":"Kerala","33":"Tamil Nadu","34":"Puducherry",
  "35":"Andaman and Nicobar Islands","36":"Telangana","37":"Andhra Pradesh","38":"Ladakh","97":"Other Territory",
};

/** GST place of supply for exports: outside India. */
export const EXPORT_PLACE = "96";

export function validGstin(value:string) {
  if (!states[value.slice(0,2)] || !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value)) return false;
  let sum=0;
  for(let i=0;i<14;i++) {
    const product=parseInt(value[i],36)*(i%2===0?1:2);
    sum+=Math.floor(product/36)+product%36;
  }
  return ((36-sum%36)%36).toString(36).toUpperCase()===value[14];
}

export type B2bRow = {
  supplier:string; recipient:string; name:string; number:string; date:Date; place:string;
  taxable:string; rate:string; gross:string; cgst:string; sgst:string; igst:string;
  /** Zero-rated part of the invoice, reported outside the B2B table but still in its value. */
  exempt?:string;
  /** SEZ supplies with IGST (SEZWP) or under a LUT (SEZWOP), or deemed exports (DEXP); regular when left out. */
  supplyType?:string|null;
};

/** The GST Returns Offline Tool's "Invoice Type" for each kind of B2B supply. */
export const B2B_INVOICE_TYPE:Record<string,string>={ SEZWP:"SEZ supplies with payment", SEZWOP:"SEZ supplies without payment", DEXP:"Deemed Exp" };
export const b2bInvoiceType=(supplyType?:string|null)=>(supplyType && B2B_INVOICE_TYPE[supplyType]) || "Regular B2B";
/** Supplies to an SEZ are inter-state wherever the SEZ is: IGST, or none under a LUT. */
export const isSez=(supplyType?:string|null)=>supplyType==="SEZWP"||supplyType==="SEZWOP";

const SPLIT = "The posted tax split, invoice value, rate and place of supply must agree.";

export function validateB2b(r:B2bRow) {
  if (!validGstin(r.supplier)||!validGstin(r.recipient)||r.supplier===r.recipient) throw Error("Check the supplier and recipient GSTINs.");
  if (!Object.hasOwn(states,r.place)) throw Error("Select the place of supply.");
  if (!/^[A-Za-z0-9][A-Za-z0-9/-]{0,15}$/.test(r.number)) throw Error("Check the invoice number (up to 16 letters, digits, slashes or hyphens).");
  if (!r.name.trim() || /^[=+@\-\s]*[=+@\-]/.test(r.name.trim()) || /[\r\n\t]/.test(r.name)) throw Error("Check the registered recipient name.");
  const local=r.supplier.slice(0,2)===r.place && !isSez(r.supplyType);
  const tax=dec(r.cgst).plus(r.sgst).plus(r.igst);
  // Under a LUT no tax is charged, but the rate that would apply is still reported.
  const due=r.supplyType==="SEZWOP" ? dec(0) : dec(money2(dec(r.taxable).times(r.rate).div(100)));
  if(!dec(r.taxable).gt(0) || !dec(r.rate).gt(0) || [r.cgst,r.sgst,r.igst].some(v=>dec(v).lt(0)) ||
    tax.minus(due).abs().gt(1) ||
    (local ? !dec(r.igst).isZero() || dec(r.cgst).minus(r.sgst).abs().gt(1) : !dec(r.cgst).plus(r.sgst).isZero())) {
    throw Error(SPLIT);
  }
}

/** One invoice's rows (one per GST rate): each row is checked, and together they must make up the invoice value. */
export function validateB2bInvoice(rows:B2bRow[]) {
  if(!rows.length) throw Error(SPLIT);
  const [first]=rows;
  for(const r of rows) {
    validateB2b(r);
    if(r.number!==first.number||r.recipient!==first.recipient||r.place!==first.place||!dec(r.gross).eq(first.gross)) throw Error(SPLIT);
  }
  if(new Set(rows.map(r=>dec(r.rate).toFixed(2))).size!==rows.length) throw Error(SPLIT);
  const value=rows.reduce((s,r)=>s.plus(r.taxable).plus(r.cgst).plus(r.sgst).plus(r.igst),dec(first.exempt??0));
  // The invoice value may be rounded to the rupee.
  if(value.minus(dec(first.gross)).abs().gte(1)) throw Error(SPLIT);
}

/** 05-Dec-2026, the date format the GST Returns Offline Tool expects. */
export const gstDate=(d:Date)=>d.toLocaleDateString("en-GB",{day:"2-digit",month:"short",year:"numeric",timeZone:"UTC"}).replaceAll(" ","-").replace("Sept","Sep");

export function b2bCsv(rows:B2bRow[]) {
  const header="GSTIN/UIN of Recipient,Receiver Name,Invoice Number,Invoice date,Invoice Value,Place Of Supply,Reverse Charge,Applicable % of Tax Rate,Invoice Type,E-Commerce GSTIN,Rate,Taxable Value,Cess Amount";
  const byInvoice=new Map<string,B2bRow[]>();
  for(const r of rows) byInvoice.set(r.supplier+"|"+r.number,[...(byInvoice.get(r.supplier+"|"+r.number)??[]),r]);
  for(const group of byInvoice.values()) {
    try { validateB2bInvoice(group); } catch(e) { throw Error(`Invoice ${group[0].number}: ${e instanceof Error?e.message:"check its details."}`); }
  }
  const lines=rows.map(r=>{
    const fields=[r.recipient,r.name,r.number,gstDate(r.date),money2(r.gross),r.place+"-"+states[r.place],"N","",b2bInvoiceType(r.supplyType),"",dec(r.rate).toFixed(2),money2(r.taxable),"0.00"];
    return fields.map(v=>'"'+v.replaceAll('"','""')+'"').join(",");
  });
  return [header,...lines,""].join("\r\n");
}

export type HsnRow = { hsn:string; description:string; unit:string; rate:string; qty:string; taxable:string; igst:string; cgst:string; sgst:string };

/** GSTR-1 table 12 (HSN-wise summary) in the GST Returns Offline Tool's CSV layout. */
export function hsnCsv(rows:HsnRow[]) {
  const header="HSN,Description,UQC,Total Quantity,Total Value,Rate,Taxable Value,Integrated Tax Amount,Central Tax Amount,State/UT Tax Amount,Cess Amount";
  const lines=rows.map(r=>{
    if(!/^(\d{4}|\d{6}|\d{8})$/.test(r.hsn)) throw Error("Every item needs a 4, 6 or 8 digit HSN or SAC code before the HSN summary can be filed.");
    const service=isService(r.hsn);
    const uqc=service?"NA":r.unit+"-"+(UQC[r.unit]??"Others").toUpperCase();
    const total=dec(r.taxable).plus(r.igst).plus(r.cgst).plus(r.sgst);
    const fields=[r.hsn,r.description.slice(0,30),uqc,service?"0.00":dec(r.qty).toFixed(2),money2(total),dec(r.rate).toFixed(2),money2(r.taxable),money2(r.igst),money2(r.cgst),money2(r.sgst),"0.00"];
    return fields.map(v=>'"'+v.replaceAll('"','""')+'"').join(",");
  });
  return [header,...lines,""].join("\r\n");
}
