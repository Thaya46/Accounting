"use client";
import { useActionState, useState } from "react";
import { isMoneyAccount } from "@/lib/accounting/account-roles";
import { recordBill } from "./actions";

type Account = {id:string;name:string;type:string;subtype:string|null;partyType:string|null};
export function BillingForm({workspaceId,accounts,today,requestId}:{workspaceId:string;accounts:Account[];today:string;requestId:string}) {
  const [error,action,busy]=useActionState(recordBill.bind(null,workspaceId),"");
  const [party,setParty]=useState(""),[mode,setMode]=useState("issue"),[gst,setGst]=useState("none"),[items,setItems]=useState(1);
  const parties = accounts.filter(a=>["DEBTOR","CREDITOR"].includes(a.partyType??"") || ["RECEIVABLE","PAYABLE"].includes(a.subtype??""));
  const sale = parties.find(a=>a.id===party)?.type === "ASSET";
  const payment = mode==="payment";
  const options = (rows:Account[])=>rows.map(a=><option key={a.id} value={a.id}>{a.name}</option>);
  return <form action={action} className="grid max-w-3xl gap-4 rounded-lg border p-5 [&_input]:rounded [&_input]:border [&_input]:p-2 [&_select]:rounded [&_select]:border [&_select]:p-2 [&_label]:grid [&_label]:gap-1">
    <input type="hidden" name="requestId" value={requestId}/>
    <label>Action<select name="mode" value={mode} onChange={e=>setMode(e.target.value)}><option value="issue">Issue invoice or enter supplier bill</option><option value="payment">Allocate receipt or payment</option></select></label>
    <label>Customer or supplier ledger<select name="party" required value={party} onChange={e=>setParty(e.target.value)}><option value="">Select ledger</option>{options(parties)}</select></label>
    <label>{payment?"Reference of posted invoice or bill":"Invoice or supplier bill number"}<input name="reference" required maxLength={100}/></label>
    <label>Voucher date<input type="date" name="date" defaultValue={today} required/></label>
    {!payment && <label>Due date<input type="date" name="due" defaultValue={today} required/></label>}
    <label>{payment?"Cash or bank account":sale?"Sales income account":"Purchase expense account"}<select key={party+mode} name="account" required><option value="">Select account</option>{options(accounts.filter(a=>a.id!==party && (payment ? isMoneyAccount(a) : a.type===(sale?"INCOME":"EXPENSE"))))}</select></label>
    {Array.from({length:payment?1:items},(_,i)=><div key={i} className="grid gap-2 sm:grid-cols-3"><label>Description<input name="item" defaultValue={payment?"Payment":""} required/></label><label>Quantity<input name="qty" type="number" step=".01" min=".01" defaultValue="1" readOnly={payment} required/></label><label>{payment?"Payment amount":"Unit price"}<input name="price" type="number" step=".01" min=".01" required/></label></div>)}
    {!payment && <><button type="button" className="w-fit underline" disabled={items>=100} onClick={()=>setItems(n=>n+1)}>Add item</button>
    <label>GST treatment<select name="gst" value={gst} onChange={e=>setGst(e.target.value)}><option value="none">No GST entered</option><option value="local">CGST + SGST</option><option value="interstate">IGST</option></select></label>
    {gst!=="none" && <><label>Combined GST rate (%)<input name="rate" type="number" step=".01" min="0" max="99.99" required/></label><label>{sale?"Output GST liability ledger":"Input GST asset ledger"}<select required name="taxAccount">{options(accounts.filter(a=>a.type===(sale?"LIABILITY":"ASSET") && a.id!==party))}</select></label></>}</>}
    {error && <p role="alert">{error}</p>}<button disabled={busy} className="w-fit rounded bg-primary px-4 py-2 text-primary-foreground">{busy?"Saving…":"Record voucher"}</button>
  </form>;
}
