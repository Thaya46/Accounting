import { dec, money2 } from "@/lib/money";

export const states:Record<string,string>={
  "01":"Jammu and Kashmir","02":"Himachal Pradesh","03":"Punjab","04":"Chandigarh","05":"Uttarakhand",
  "06":"Haryana","07":"Delhi","08":"Rajasthan","09":"Uttar Pradesh","10":"Bihar","11":"Sikkim",
  "12":"Arunachal Pradesh","13":"Nagaland","14":"Manipur","15":"Mizoram","16":"Tripura","17":"Meghalaya",
  "18":"Assam","19":"West Bengal","20":"Jharkhand","21":"Odisha","22":"Chhattisgarh","23":"Madhya Pradesh",
  "24":"Gujarat","26":"Dadra and Nagar Haveli and Daman and Diu","27":"Maharashtra","29":"Karnataka",
  "30":"Goa","31":"Lakshadweep","32":"Kerala","33":"Tamil Nadu","34":"Puducherry",
  "35":"Andaman and Nicobar Islands","36":"Telangana","37":"Andhra Pradesh","38":"Ladakh","97":"Other Territory",
};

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
};

export function validateB2b(r:B2bRow) {
  if (!validGstin(r.supplier)||!validGstin(r.recipient)||r.supplier===r.recipient) throw Error("Check the supplier and recipient GSTINs.");
  if (!Object.hasOwn(states,r.place)) throw Error("Select the place of supply.");
  if (!/^[A-Za-z0-9][A-Za-z0-9/-]{0,15}$/.test(r.number)) throw Error("Check the invoice number (up to 16 letters, digits, slashes or hyphens).");
  if (!r.name.trim() || /^[=+@\-\s]*[=+@\-]/.test(r.name.trim()) || /[\r\n\t]/.test(r.name)) throw Error("Check the registered recipient name.");
  const local=r.supplier.slice(0,2)===r.place;
  const tax=dec(r.cgst).plus(r.sgst).plus(r.igst);
  if(!dec(r.taxable).gt(0) || !dec(r.rate).gt(0) || [r.cgst,r.sgst,r.igst].some(v=>dec(v).lt(0)) ||
    !tax.eq(money2(dec(r.taxable).times(r.rate).div(100))) || !dec(r.gross).eq(tax.plus(r.taxable)) ||
    (local ? !dec(r.igst).isZero() || dec(r.cgst).minus(r.sgst).abs().gt("0.01") : !dec(r.cgst).plus(r.sgst).isZero())) {
    throw Error("The posted tax split, invoice value, rate and place of supply must agree.");
  }
}

export function b2bCsv(rows:B2bRow[]) {
  const header="GSTIN/UIN of Recipient,Receiver Name,Invoice Number,Invoice date,Invoice Value,Place Of Supply,Reverse Charge,Applicable % of Tax Rate,Invoice Type,E-Commerce GSTIN,Rate,Taxable Value,Cess Amount";
  const lines=rows.map(r=>{
    validateB2b(r);
    const date=r.date.toLocaleDateString("en-GB",{day:"2-digit",month:"short",year:"numeric",timeZone:"UTC"}).replaceAll(" ","-").replace("Sept","Sep");
    const fields=[r.recipient,r.name,r.number,date,money2(r.gross),r.place+"-"+states[r.place],"N","","Regular B2B","",r.rate,money2(r.taxable),"0.00"];
    return fields.map(v=>'"'+v.replaceAll('"','""')+'"').join(",");
  });
  return [header,...lines,""].join("\r\n");
}
