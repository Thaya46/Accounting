import { isoDate } from "@/lib/dates";

/** Preserve the scheduled day across short months, including a January 31 start. */
export function occurrenceDate(start:Date,index:number) {
  const y=start.getUTCFullYear(),m=start.getUTCMonth()+index;
  const last=new Date(Date.UTC(y,m+1,0)).getUTCDate();
  return isoDate(new Date(Date.UTC(y,m,Math.min(start.getUTCDate(),last))));
}
