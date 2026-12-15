import { expect,it } from "vitest";
import { matchStatement } from "@/lib/accounting/statement-match";
import { occurrenceDate } from "@/lib/accounting/monthly";

it("matches signed amounts one-to-one and leaves duplicate statement rows for review",()=>{
  const result=matchStatement("date,amount\n2026-11-01,25\n2026-11-02,-40\n2026-11-02,-40\n2026-11-02,99",[
    {id:"a",date:"2026-11-01",amount:"25.00"},{id:"b",date:"2026-11-02",amount:"-40.00"}]);
  expect(result.map(r=>r.status)).toEqual(["Matched","Ambiguous","Ambiguous","Unmatched"]);
  expect(result.map(r=>r.id)).toEqual(["a",null,null,null]);
});
it("restores the chosen monthly day after February",()=>{
  const start=new Date("2024-01-31");
  expect(occurrenceDate(start,1)).toBe("2024-02-29");
  expect(occurrenceDate(start,2)).toBe("2024-03-31");
});
