import {expect,it} from "vitest";
import {b2bCsv,validGstin,states,type B2bRow} from "@/lib/accounting/gst-india";
function id(prefix:string) {return Array.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ").map(c=>prefix+c).find(validGstin)!;}
const invoice:B2bRow={supplier:id("33ABCDE1234F1Z"),recipient:id("29ABCDE1234F1Z"),name:'Example, Ltd',number:"INV/01",date:new Date("2026-09-01"),place:"29",rate:"18",taxable:"100",gross:"118",cgst:"0",sgst:"0",igst:"18"};
it("validates state prefixes and check digits",()=>{
 expect(Object.keys(states)).toHaveLength(37);
 expect(validGstin(invoice.supplier)).toBe(true);
 expect(validGstin("00ABCDE1234F1Z0")).toBe(false);
 expect(validGstin(invoice.supplier.slice(0,-1)+"!")).toBe(false);
});
it("exports once per reviewed invoice with offline-tool dates and escaped CSV fields",()=>{
 expect(b2bCsv([invoice])).toContain('"Example, Ltd","INV/01","01-Sep-2026","118.00","29-Karnataka"');
 expect(()=>b2bCsv([{...invoice,place:"33"}])).toThrow(/split/);
 expect(()=>b2bCsv([{...invoice,gross:"120"}])).toThrow(/split/);
});
