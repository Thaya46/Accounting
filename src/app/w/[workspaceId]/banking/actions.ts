"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { ApiError, badRequest } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import {
  createFromLine, deleteStatement, ignoreLine, importStatement, lineCandidates, matchLine, reconcileStatement, rematch, unmatchLine,
} from "@/lib/accounting/bank-statements";
import { partyBills } from "@/lib/accounting/cheques";
import { readTable, SpreadsheetError } from "@/lib/import/table";

const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();
const MAX_BYTES = 3 * 1024 * 1024;

export async function uploadStatementAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  let id = "";
  const result = await actionResult(async () => {
    const file = data.get("file");
    if (!(file instanceof File) || !file.size) throw badRequest("Choose the statement file.");
    if (file.size > MAX_BYTES) throw badRequest("The file is larger than 3 MB. Download a shorter period.");
    if (/\.pdf$/i.test(file.name)) throw badRequest("PDF statements can't be read. Download the statement as Excel or CSV instead.");
    let rows: string[][];
    try {
      rows = readTable(file.name, new Uint8Array(await file.arrayBuffer())).rows;
    } catch (e) {
      if (e instanceof SpreadsheetError) throw badRequest(e.message);
      throw e;
    }
    const r = await importStatement(ctx, { accountId: field(data, "accountId"), fileName: file.name, text: rows });
    id = r.id;
    const parts = [`${r.added} ${r.added === 1 ? "line" : "lines"} added, ${r.matched} matched to entries in the books`];
    if (r.duplicates) parts.push(`${r.duplicates} already uploaded before`);
    if (r.skipped) parts.push(`${r.skipped} skipped (opening balance, totals or rows without a date)`);
    return parts.join("; ") + ".";
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${ws}/banking`);
  redirect(`/w/${ws}/banking/${id}?saved=${encodeURIComponent(result.message)}`);
}

export async function lineAction(ws: string, statementId: string, lineId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const op = field(data, "op");
  const result = await actionResult(async () => {
    try {
      if (op === "IGNORE" || op === "UNIGNORE") return await ignoreLine(ctx, lineId, op === "IGNORE"), op === "IGNORE" ? "Ignored." : "Back in the unmatched lines.";
      if (op === "UNMATCH") return await unmatchLine(ctx, lineId), "Unmatched.";
      if (op === "MATCH") {
        if (!field(data, "journalLineId")) throw badRequest("Choose the entry.");
        await matchLine(ctx, lineId, field(data, "journalLineId"));
        return "Matched.";
      }
      if (op === "CREATE") {
        const t = await createFromLine(ctx, lineId, { ledgerId: field(data, "ledgerId"), billRef: field(data, "billRef"), narration: field(data, "narration") });
        return t.status === "POSTED" ? `Entry ${t.number} posted and matched.` : `Entry ${t.number} made; it is matched once approved.`;
      }
      throw badRequest("Unknown action.");
    } catch (e) {
      if (e instanceof ZodError) throw badRequest("Choose the ledger.");
      throw e;
    }
  });
  if (result?.ok) revalidatePath(`/w/${ws}/banking/${statementId}`);
  return result;
}

export async function candidatesAction(ws: string, lineId: string) {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  return lineCandidates(ctx, lineId);
}

export async function billsAction(ws: string, accountId: string, asOf: string) {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return [];
  const bills = await partyBills(ctx.workspace.id, accountId, asOf);
  return bills.map((b) => ({ ...b, label: `${b.refNo} · ${formatMoney(b.pending, ctx.workspace.defaultCurrency, { decimals: true })} due${b.dueDate ? ` ${formatDate(b.dueDate)}` : ""}` }));
}

export async function rematchAction(ws: string, statementId: string, _prev: ActionResult): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await actionResult(async () => {
    const n = await rematch(ctx, statementId);
    return n ? `${n} more ${n === 1 ? "line" : "lines"} matched.` : "No new matches. Make entries for the lines left, or match them by hand.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/banking/${statementId}`);
  return result;
}

export async function reconcileAction(ws: string, statementId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await actionResult(async () => {
    try {
      const r = await reconcileStatement(ctx, statementId, { balance: field(data, "balance").replace(/,/g, ""), acceptDifference: data.get("accept") === "on" });
      const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
      return `${r.lineCount} ${r.lineCount === 1 ? "line" : "lines"} reconciled to ${formatDate(r.statementDate)}${Number(r.difference) ? `, with a difference of ${money(r.difference)}` : ""}.${r.later ? ` ${r.later} matched ${r.later === 1 ? "entry is" : "entries are"} dated after the statement and wait for the next one.` : ""}`;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && /differs from the cleared balance/.test(e.message)) {
        const d = e.details as { clearedBalance?: string; difference?: string } | undefined;
        const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
        throw badRequest(`The books show ${money(d?.clearedBalance ?? "0")} cleared, ${money(d?.difference ?? "0")} away from the statement. Match the remaining lines first, or tick the box to record the difference.`);
      }
      if (e instanceof ZodError) throw badRequest("Enter the closing balance as on the statement.");
      throw e;
    }
  });
  if (result?.ok) revalidatePath(`/w/${ws}/banking/${statementId}`);
  return result;
}

export async function deleteStatementAction(ws: string, statementId: string, _prev: ActionResult): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await actionResult(async () => (await deleteStatement(ctx, statementId), "Deleted."));
  if (!result?.ok) return result;
  revalidatePath(`/w/${ws}/banking`);
  redirect(`/w/${ws}/banking?saved=${encodeURIComponent("Statement deleted. Entries made from it are kept.")}`);
}
