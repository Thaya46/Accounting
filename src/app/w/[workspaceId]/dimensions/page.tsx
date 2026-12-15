import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { parseISODate, todayInTimeZone, financialYearFor } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { addDimension, tagVoucher } from "./actions";

export default async function Dimensions({params,searchParams}:{params:Promise<{workspaceId:string}>;searchParams:Promise<{from?:string;to?:string;kind?:string}>}) {
  const {workspaceId:ws}=await params;
  const ctx=await requireWorkspace(ws,"REPORTS_VIEW");
  const input=await searchParams;
  const fy=financialYearFor(todayInTimeZone(ctx.workspace.timeZone),ctx.workspace.fyStartMonth);
  const from=parseISODate(input.from||fy.from),to=parseISODate(input.to||fy.to);
  const kind=input.kind==="Cost centre"?"Cost centre":"Project";
  const [dimensions,totals]=await Promise.all([
    prisma.$queryRaw<{id:string;kind:string;name:string}[]>`SELECT id,kind,name FROM reporting_dimensions WHERE "workspaceId"=${ws} ORDER BY kind,name`,
    prisma.$queryRaw<{name:string|null;income:string;expenses:string}[]>`SELECT d.name,
      sum(CASE WHEN a.type='INCOME' THEN l.credit-l.debit ELSE 0 END)::text AS income,
      sum(CASE WHEN a.type='EXPENSE' THEN l.debit-l.credit ELSE 0 END)::text AS expenses
      FROM journal_lines l JOIN journal_entries j ON j.id=l."journalEntryId" JOIN accounts a ON a.id=l."accountId"
      LEFT JOIN transactions t ON t."workspaceId"=j."workspaceId" AND (t."journalEntryId"=j.id OR t."reversalEntryId"=j.id)
      LEFT JOIN transaction_dimensions td ON td."transactionId"=t.id AND td.kind=${kind}
      LEFT JOIN reporting_dimensions d ON d.id=td."dimensionId"
      WHERE j."workspaceId"=${ws} AND j.date BETWEEN ${from} AND ${to} AND a.type IN ('INCOME','EXPENSE')
      GROUP BY d.id,d.name ORDER BY d.name`
  ]);
  const money=(amount:string)=>formatMoney(amount,ctx.workspace.defaultCurrency);
  return <section className="space-y-5 [&_label]:grid [&_form]:flex [&_form]:flex-wrap [&_form]:items-end [&_form]:gap-3 [&_input]:border [&_select]:border [&_button]:rounded [&_button]:border [&_button]:px-3 [&_th]:p-2 [&_td]:p-2">
    <h1 className="text-2xl font-semibold">Project and cost centre profitability</h1>
    <form><label>Group by<select name="kind" defaultValue={kind}><option>Project</option><option>Cost centre</option></select></label><label>From<input name="from" type="date" defaultValue={from.toISOString().slice(0,10)}/></label><label>Through<input name="to" type="date" defaultValue={to.toISOString().slice(0,10)}/></label><button>View</button></form>
    <table><thead><tr><th>{kind}</th><th>Income</th><th>Expenses</th><th>Profit / loss</th></tr></thead><tbody>{totals.map(r=><tr key={r.name??""}><td>{r.name??"Unassigned"}</td><td>{money(r.income)}</td><td>{money(r.expenses)}</td><td>{money(dec(r.income).minus(r.expenses).toString())}</td></tr>)}</tbody></table>
    {!totals.length && <p>No income or expense postings in this period.</p>}
    {ctx.permissions.has("SETTINGS_MANAGE") && <>
      <h2 className="font-semibold">Projects and cost centres</h2><form action={addDimension.bind(null,ws)}><label>Type<select name="kind"><option>Project</option><option>Cost centre</option></select></label><label>Name<input required name="name" maxLength={120}/></label><button>Add</button></form>
      {dimensions.length>0 && <form action={tagVoucher.bind(null,ws)}><label>Transaction number<input required name="number" type="number" min="1"/></label><label>Assign entire transaction to<select required name="dimension">{dimensions.map(d=><option key={d.id} value={d.id}>{d.kind} · {d.name}</option>)}</select></label><button>Assign</button></form>}</>}
  </section>;
}
