import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { todayInTimeZone } from "@/lib/dates";
import { searchIntent } from "./intent";

type Hit = { kind: string; id: string; title: string; detail: string; path: string };
const sql = Prisma.sql;

export async function searchWorkspace(ctx: WorkspaceContext, query: string, page: number) {
  const ws = ctx.workspace.id;
  const intent = searchIntent(query, todayInTimeZone(ctx.workspace.timeZone), ctx.workspace.fyStartMonth);
  if (!intent.terms.length && !intent.from && !intent.bounds.length && !intent.mine) return { intent, hits: [] as Hit[] };
  const has = ctx.permissions;
  const own = intent.mine || !has.has("TRANSACTION_VIEW");
  const sources = [sql`
    SELECT 'Transaction' AS kind, t.id, t.description AS title,
      concat_ws(' · ', t.type, t.status, t.currency || ' ' || t.amount, t.date, c.name) AS detail,
      '/transactions/' || t.id AS path,
      concat_ws(' ', t."createdByName", t.reference, t."invoiceNumber", t."voucherType", t."paymentMethod",
        t.notes, t."rawInput", d.name, cr.name, cu.name, v.name, party.name, array_to_string(c.keywords,' '),
        'TXN-' || lpad(t.number::text,greatest(4,length(t.number::text)),'0')) AS keywords, t.date AS day
    FROM transactions t LEFT JOIN account_categories c ON c.id=t."categoryId"
      LEFT JOIN accounts d ON d.id=t."debitAccountId" LEFT JOIN accounts cr ON cr.id=t."creditAccountId"
      LEFT JOIN accounts party ON party.id=t."partyLedgerId"
      LEFT JOIN customers cu ON cu.id=t."customerId" LEFT JOIN vendors v ON v.id=t."vendorId"
    WHERE t."workspaceId"=${ws} ${own ? sql`AND t."createdById"=${ctx.user.id}` : Prisma.empty}
  `];
  if (intent.currency) sources[0] = sql`${sources[0]} AND t.currency = ${intent.currency}`;
  for (const { comparison, amount } of intent.bounds) {
    const op = comparison === "at least" ? sql`>=` : comparison === "at most" ? sql`<=` : comparison === "exactly" ? sql`=` :
      ["over","above","more than","greater than"].includes(comparison) ? sql`>` : sql`<`;
    sources[0] = sql`${sources[0]} AND t.amount ${op} ${amount}::numeric`;
  }
  const directoryKind = ["account","category","journal","customer","vendor","role","member","import","export","audit","bill","invitation","reconciliation","integration"].find(kind => intent.terms.includes(kind));
  const transactionType = !directoryKind && ["expense", "income", "transfer"].find(type => intent.terms.includes(type));
  if (transactionType) sources[0] = sql`${sources[0]} AND t.type::text = ${transactionType.toUpperCase()}`;
  if (!intent.bounds.length && !intent.mine && !transactionType) {
    if (has.has("ACCOUNTS_MANAGE") || has.has("REPORTS_VIEW"))
      sources.push(sql`SELECT 'Account', id, name, concat_ws(' · ',code,type,subtype), '/accounts/' || id, concat_ws(' ',description,"bankName"), "createdAt"::date FROM accounts WHERE "workspaceId"=${ws}`);
    if (has.has("ACCOUNTS_MANAGE")) sources.push(
      sql`SELECT 'Category',id,name,kind::text,'/categories',array_to_string(keywords,' '),"createdAt"::date FROM account_categories WHERE "workspaceId"=${ws}`,
      sql`SELECT 'Customer',id,name,concat_ws(' · ',email,phone),'/contacts',"taxId","createdAt"::date FROM customers WHERE "workspaceId"=${ws}`,
      sql`SELECT 'Vendor',id,name,concat_ws(' · ',email,phone),'/contacts',"taxId","createdAt"::date FROM vendors WHERE "workspaceId"=${ws}`);
    if (has.has("USERS_MANAGE")) sources.push(
      sql`SELECT 'Member',m.id,u.name,concat_ws(' · ',u.email,r.name),'/users',concat_ws(' ',m.department,m."employeeId",m.status),m."createdAt"::date FROM workspace_memberships m JOIN users u ON u.id=m."userId" JOIN roles r ON r.id=m."roleId" WHERE m."workspaceId"=${ws}`,
      sql`SELECT 'Role',id,name,coalesce(description,''),'/users','',"createdAt"::date FROM roles WHERE "workspaceId"=${ws}`);
    if (has.has("REPORTS_VIEW")) sources.push(sql`SELECT 'Journal',j.id,j.description,concat_ws(' · ',j.date,j."totalDebit",j."postedByName"),'/reports/journal',concat_ws(' ',j.reference,'JE-'||lpad(j.number::text,greatest(4,length(j.number::text)),'0'),(SELECT string_agg(concat_ws(' ',a.name,l.description),' ') FROM journal_lines l JOIN accounts a ON a.id=l."accountId" WHERE l."journalEntryId"=j.id)),j.date FROM journal_entries j WHERE j."workspaceId"=${ws}`);
    if (has.has("USERS_MANAGE")) sources.push(sql`SELECT 'Invitation',id,name,concat_ws(' · ',email,status),'/users',department,"createdAt"::date FROM workspace_invitations WHERE "workspaceId"=${ws}`);
    if (has.has("REPORTS_VIEW") || has.has("ACCOUNTS_MANAGE")) sources.push(
      sql`SELECT 'Account group',id,name,nature::text,'/accounts',code,"createdAt"::date FROM account_groups WHERE "workspaceId"=${ws}`,
      sql`SELECT 'Reconciliation',r.id,a.name,concat_ws(' · ',r."statementDate",r."statementBalance"),'/accounts/'||a.id||'?tab=reconcile',r."completedByName",r."statementDate" FROM reconciliations r JOIN accounts a ON a.id=r."accountId" WHERE r."workspaceId"=${ws}`);
    if (has.has("REPORTS_VIEW")) sources.push(sql`SELECT 'Bill',b.id,b."refNo",concat_ws(' · ',a.name,b.amount,b."dueDate"),CASE WHEN a.type='LIABILITY' THEN '/reports/bills-payable' ELSE '/reports/bills-receivable' END,b.type::text,b."createdAt"::date FROM bill_allocations b JOIN accounts a ON a.id=b."accountId" WHERE b."workspaceId"=${ws}`);
    if (has.has("SETTINGS_MANAGE")) sources.push(sql`SELECT 'Integration',m.id,a.name,concat_ws(' · ',m."adapterKey",m."externalCode"),'/integrations',m."externalName",m."updatedAt"::date FROM integration_account_mappings m JOIN accounts a ON a.id=m."accountId" WHERE m."workspaceId"=${ws}`);
    if (has.has("AUDIT_VIEW")) sources.push(sql`SELECT 'Audit',id,action,concat_ws(' · ',"actorName","entityType","createdAt"::date),'/audit',reason,"createdAt"::date FROM audit_events WHERE "workspaceId"=${ws}`);
    if (has.has("DATA_IMPORT")) sources.push(sql`SELECT 'Import',id,"fileName",status::text,'/import',"importedByName","createdAt"::date FROM import_jobs WHERE "workspaceId"=${ws}`);
    if (has.has("DATA_EXPORT")) sources.push(sql`SELECT 'Export',id,"fileName",concat_ws(' · ',"adapterKey",status),'/export',"createdByName","createdAt"::date FROM export_jobs WHERE "workspaceId"=${ws}`);
  }
  const filters = intent.terms.map(term => sql`strpos(lower(concat_ws(' ',kind,title,detail,keywords)), ${term}) > 0`);
  if (directoryKind && !intent.bounds.length && !intent.mine && !intent.terms.includes("transaction")) {
    filters.push(sql`lower(kind) = ${directoryKind}`);
  }
  if (intent.from) filters.push(sql`day BETWEEN ${intent.from}::date AND ${intent.to}::date`);
  const hits = await prisma.$queryRaw<Hit[]>(sql`
    WITH records AS (${Prisma.join(sources," UNION ALL ")})
    SELECT kind,id,title,detail,path FROM records
    ${filters.length ? sql`WHERE ${Prisma.join(filters," AND ")}` : Prisma.empty}
    ORDER BY (lower(title)=${query.trim().toLowerCase()}) DESC, day DESC, kind, id
    LIMIT 26 OFFSET ${(page-1)*25}`);
  return { intent, hits };
}
