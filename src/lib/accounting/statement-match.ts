import { parseISODate } from "@/lib/dates";
import { dec, money2 } from "@/lib/money";

/** Two-column CSV. Positive amounts increase the natural balance of the selected account. */
export function matchStatement(csv:string,lines:{id:string;date:string;amount:string}[]) {
  const [header,...rows]=csv.trim().replace(/^\uFEFF/,"").split(/\r?\n/);
  if(header.trim().toLowerCase()!=="date,amount") throw new Error("Use the columns date,amount.");
  if (!rows.length || rows.length>5000) throw new Error("Include between 1 and 5,000 statement rows.");
  const ledger=new Map<string,string[]>();
  for (const l of lines) {
    const key=l.date+"|"+money2(l.amount);
    const group=ledger.get(key)??[]; group.push(l.id); ledger.set(key,group);
  }
  const entries=rows.map((row,i)=>{
    const parts=row.split(",").map(s=>s.trim());
    if(parts.length!==2 || !/^-?\d{1,16}(\.\d{1,2})?$/.test(parts[1])) throw new Error("Invalid amount or column count on row "+(i+2));
    parseISODate(parts[0]);
    if(dec(parts[1]).isZero()) throw new Error("Zero movement on row "+(i+2));
    return {key:parts[0]+"|"+money2(parts[1]),text:row};
  });
  const counts=new Map<string,number>();
  for(const r of entries) counts.set(r.key,(counts.get(r.key)??0)+1);
  return entries.map(r=>{
    const matches=ledger.get(r.key)??[];
    const unique=matches.length===1 && counts.get(r.key)===1;
    return {row:r.text,id:unique?matches[0]:null,status:unique?"Matched":matches.length?"Ambiguous":"Unmatched"};
  });
}
