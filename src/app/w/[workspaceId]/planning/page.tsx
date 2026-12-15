import { prisma } from "@/lib/db";
import { requireWorkspace } from "@/lib/auth/guards";
import { isoDate,parseISODate,todayInTimeZone } from "@/lib/dates";
import { accountBalances } from "@/lib/accounting/reports";
import { occurrenceDate } from "@/lib/accounting/monthly";
import { dec,formatMoney } from "@/lib/money";
import { saveBudget,addSchedule,generateDue } from "./actions";

export default async function Planning({params,searchParams}:{params:Promise<{workspaceId:string}>;searchParams:Promise<{month?:string}>}) {
  const {workspaceId:ws}=await params;
  const ctx=await requireWorkspace(ws,"REPORTS_VIEW");
  const today=todayInTimeZone(ctx.workspace.timeZone), requested=(await searchParams).month;
  const month=requested && /^\d{4}-(0[1-9]|1[0-2])$/.test(requested)?requested:today.slice(0,7);
  const start=parseISODate(month+"-01"),end=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0));
  const [balances,budgets,schedules]=await Promise.all([accountBalances(ws,{from:isoDate(start),to:isoDate(end)}),prisma.monthlyBudget.findMany({where:{account:{workspaceId:ws},month:start}}),prisma.monthlySchedule.findMany({where:{workspaceId:ws},orderBy:{name:"asc"}})]);
  const budget=new Map(budgets.map(b=>[b.accountId,b.amount.toString()]));
  const active=balances.filter(a=>a.isActive),profit=balances.filter(a=>["INCOME","EXPENSE"].includes(a.type));
  const opts=(rows:typeof active)=>rows.map(a=><option value={a.id} key={a.id}>{a.code} · {a.name}</option>);
  const manage=ctx.permissions.has("SETTINGS_MANAGE");
  const fmt=(v:string)=>formatMoney(v,ctx.workspace.defaultCurrency);
  return <section className="space-y-5 [&_form]:flex [&_form]:flex-wrap [&_form]:items-end [&_form]:gap-3 [&_label]:grid [&_input]:border [&_select]:border [&_button]:rounded [&_button]:border [&_button]:px-3 [&_td]:p-2 [&_th]:p-2">
    <h1 className="text-2xl font-semibold">Budgets and recurring journals</h1><form><label>Budget month<input name="month" type="month" defaultValue={month}/></label><button>View month</button></form>
    <table><thead><tr><th>Account</th><th>Budget</th><th>Actual</th><th>Actual less budget</th></tr></thead><tbody>{profit.filter(a=>budget.has(a.id)||!dec(a.balance).isZero()).map(a=><tr key={a.id}><td>{a.name}</td><td>{budget.has(a.id)?fmt(budget.get(a.id)!):"Unbudgeted"}</td><td>{fmt(a.balance)}</td><td>{budget.has(a.id)?fmt(dec(a.balance).minus(budget.get(a.id)!).toString()):"—"}</td></tr>)}</tbody></table>
    {manage && <form action={saveBudget.bind(null,ws)}><input type="hidden" name="month" value={month}/><label>Budget account<select name="account">{opts(profit.filter(a=>a.isActive))}</select></label><label>Monthly target<input name="amount" type="number" step=".01" min="0" required/></label><button>Save budget</button></form>}
    <h2 className="font-semibold">Monthly journal schedules</h2>
    {manage && <form action={addSchedule.bind(null,ws)}><label>Description<input name="name" required/></label><label>Debit<select name="debit">{opts(active)}</select></label><label>Credit<select name="credit">{opts(active)}</select></label><label>Monthly amount<input name="amount" type="number" step=".01" min=".01" required/></label><label>First date<input type="date" name="firstDate" defaultValue={today} required/></label><label>Months<input type="number" name="occurrences" min="1" max="600" defaultValue="12" required/></label><button>Add schedule</button></form>}
    {schedules.map(s=><div key={s.id}><strong>{s.name}</strong> · {fmt(s.amount.toString())} · {s.generated}/{s.occurrences} drafts generated
      {s.generated<s.occurrences && <> · Next {occurrenceDate(s.firstDate,s.generated)}
      {ctx.permissions.has("TRANSACTION_CREATE") && occurrenceDate(s.firstDate,s.generated)<=today && <form action={generateDue.bind(null,ws,s.id)}><button>Generate due drafts (up to 12)</button></form>}</>}</div>)}
  </section>;
}
