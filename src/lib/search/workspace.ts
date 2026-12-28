import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { PermissionKey } from "@/lib/permissions";
import { todayInTimeZone } from "@/lib/dates";
import { CATEGORY_KEYS, type Category } from "./categories";
import { searchIntent, type SearchIntent } from "./intent";

/**
 * Search over every kind of record in a workspace. Each kind is a source: a SELECT with the same columns, joined
 * into one statement, so a search is one round trip however many kinds there are. A source is only added when the
 * person may open the page it links to.
 *
 * A word is found in a record when it is in the record's own text, or when it names the kind of record itself:
 * "sales" stands for every sale, "bounced" for every bounced cheque.
 */
export type Hit = {
  cat: Category; what: string; id: string; title: string; sub: string; day: Date | null;
  amount: Prisma.Decimal | null; currency: string | null; status: string | null; path: string;
};
export type SearchGroup = { key: Category; count: number; total: Prisma.Decimal | null; hits: Hit[] };

const PER_GROUP = 5;
export const PAGE_SIZE = 25;

const { sql, raw, empty, join } = Prisma;
type Sql = Prisma.Sql;
const lit = (s: string) => raw(`'${s.replaceAll("'", "''")}'::text`);

/** Words that name a kind of record. `=word` must be typed in full; the others also match from four letters on. */
type Says = { words: string; when?: Sql };
const says = (words: string, term: string) =>
  words.split(" ").some((w) => (w.startsWith("=") ? w.slice(1) === term : w === term || (term.length >= 4 && w.startsWith(term))));

type Source = {
  cat: Category | Sql;
  what: string | Sql;
  id: Sql; title: Sql; sub: Sql; path: Sql;
  /** The date it carries, or for names and settings the day it was added (which is only searched, not shown). */
  day: Sql; added?: boolean;
  amount?: Sql; currency?: Sql;
  /** What counts towards the category's total, in the workspace's own currency. */
  counts?: Sql;
  status?: Sql; number?: Sql; by?: Sql;
  /** A number of its own beside the title; typed in full, it comes first. */
  ref?: Sql;
  from: Sql;
  /** Searched anywhere inside. */
  text: Sql;
  /** Searched from the start of a word, so "rent" doesn't find "current asset". */
  tags?: Sql;
  kind: Says[];
  /** Other places a word may be, such as the lines of an invoice. */
  also?: (inText: (text: Sql) => Sql, term: string) => Sql[];
  /** Latest first even when the title has the word. */
  dated?: boolean;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const inTags = (term: string) => (tags: Sql) => sql`${tags} ~* ${"\\m" + escapeRe(term)}::text`;
/** Anywhere inside, except where that finds the wrong thing: "rent" is not in "current", nor 5000 in 95000. */
const inText = (term: string) => (text: Sql) =>
  /^\d+$/.test(term) ? sql`${text} ~ ${"(^|\\D)" + term}::text`
  : term.length <= 4 && !/\d/.test(term) ? inTags(term)(text)
  : sql`strpos(lower(${text}), ${term}::text) > 0`;

function sources(ctx: WorkspaceContext, intent: SearchIntent, today: string, employeeId: string | null): Source[] {
  const ws = ctx.workspace.id, me = ctx.user.id;
  const may = (...keys: PermissionKey[]) => keys.some((k) => ctx.permissions.has(k));
  const all = may("TRANSACTION_VIEW");
  const added = (alias: string) => sql`(${raw(alias)}."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE ${ctx.workspace.timeZone}::text)::date`;
  const day = (col: string) => raw(`to_char(${col}, 'FMDD Mon YYYY')`);
  /** Left out of the second line when the title already says it. */
  const unsaid = (col: string) => raw(`CASE WHEN strpos(lower(t.description), lower(${col})) = 0 THEN ${col} END`);
  const wants = (word: string) => intent.terms.includes(word);
  const out: Source[] = [];

  // ───────── Vouchers
  const isSale = sql`(t."voucherType" = 'SALES' OR (t.type = 'INCOME' AND (cg.name = 'Sales Accounts' OR cr.code LIKE '%SALES%' OR cr.code = 'INC-SERVICE' OR cr.name ~* '(sales|service) (revenue|income)|^sales\\M')))`;
  const isPurchase = sql`(t."voucherType" = 'PURCHASE' OR (t.type = 'EXPENSE' AND (dg.name = 'Purchase Accounts' OR d.code LIKE '%PURCH%')))`;
  out.push({
    cat: sql`CASE WHEN ${isSale} THEN 'sales' WHEN ${isPurchase} THEN 'purchases'
      WHEN t."voucherType" IN ('CREDIT_NOTE','DEBIT_NOTE') THEN 'notes'
      WHEN t."voucherType" = 'RECEIPT' OR t.type = 'INCOME' THEN 'receipts'
      WHEN t."voucherType" = 'PAYMENT' OR t.type = 'EXPENSE' THEN 'payments'
      WHEN t."voucherType" = 'CONTRA' OR t.type = 'TRANSFER' THEN 'transfers' ELSE 'journals' END`,
    what: sql`CASE WHEN pb."transactionId" IS NOT NULL THEN 'Point of sale' ELSE upper(left(coalesce(t."voucherType", t.type::text), 1)) || lower(replace(substr(coalesce(t."voucherType", t.type::text), 2), '_', ' ')) END`,
    id: sql`t.id`, title: sql`t.description`, path: sql`'/transactions/' || t.id`,
    sub: sql`concat_ws(' · ', 'TXN-' || lpad(t.number::text, greatest(4, length(t.number::text)), '0'), ${unsaid('t."invoiceNumber"')}, ${unsaid('coalesce(nullif(t."partyName", \'\'), party.name, cu.name, v.name)')}, ${unsaid("c.name")}, 'by ' || t."createdByName")`,
    day: sql`t.date`, amount: sql`t.amount`, currency: sql`t.currency`, status: sql`t.status::text`, number: sql`t.number`, ref: sql`t."invoiceNumber"`,
    counts: sql`CASE WHEN t.status = 'POSTED' AND NOT t.memo THEN t.amount * t."exchangeRate" END`,
    from: sql`transactions t LEFT JOIN account_categories c ON c.id = t."categoryId"
      LEFT JOIN accounts d ON d.id = t."debitAccountId" LEFT JOIN account_groups dg ON dg.id = d."groupId"
      LEFT JOIN accounts cr ON cr.id = t."creditAccountId" LEFT JOIN account_groups cg ON cg.id = cr."groupId"
      LEFT JOIN accounts party ON party.id = t."partyLedgerId" LEFT JOIN customers cu ON cu.id = t."customerId" LEFT JOIN vendors v ON v.id = t."vendorId"
      LEFT JOIN pos_bills pb ON pb."transactionId" = t.id
      WHERE t."workspaceId" = ${ws} ${intent.mine || !all ? sql`AND t."createdById" = ${me}` : empty}`,
    by: sql`t."createdById"`,
    text: sql`concat_ws(' ', t.description, t.reference, t."invoiceNumber", t."partyName", t."partyGstin", t.notes, t."rawInput", t."paymentMethod", t."createdByName", t."hsnCode",
      t.currency, t."foreignCurrency", c.name, array_to_string(c.keywords, ' '), d.name, cr.name, party.name, cu.name, v.name)`,
    kind: [
      { words: "transaction voucher txn" },
      { words: `sales sold selling turnover revenue${wants("sale") ? " bills" : ""}`, when: isSale },
      { words: "invoice inv", when: sql`t."voucherType" IN ('SALES','PURCHASE')` },
      { words: "purchases bought buying bills", when: isPurchase },
      { words: "income earned earnings", when: sql`(t.type = 'INCOME' OR ${isSale})` },
      { words: "expense expenditure spent spending spend", when: sql`(t.type = 'EXPENSE' OR ${isPurchase})` },
      { words: `receipts received collected collections${wants("received") || wants("customer") ? " payments paid" : ""}`, when: sql`(t."voucherType" = 'RECEIPT' OR (t.type = 'INCOME' AND NOT ${isSale}))` },
      { words: "payments paid", when: sql`(t."voucherType" = 'PAYMENT' OR t.type = 'EXPENSE')` },
      { words: "transfers transferred contra", when: sql`(t."voucherType" = 'CONTRA' OR t.type = 'TRANSFER')` },
      { words: "credit notes sales returns", when: sql`t."voucherType" = 'CREDIT_NOTE'` },
      { words: "debit notes purchase returns", when: sql`t."voucherType" = 'DEBIT_NOTE'` },
      { words: "journals", when: sql`(t."voucherType" = 'JOURNAL' OR (t."voucherType" IS NULL AND t.type = 'JOURNAL'))` },
      { words: "pos point sale counter bills", when: sql`pb."transactionId" IS NOT NULL` },
      { words: "memo", when: sql`t.memo` },
      ...Object.entries({ DRAFT: "=draft", PENDING_APPROVAL: "=pending =approval =waiting", APPROVED: "=approved", POSTED: "=posted", REVERSED: "=reversed =cancelled", REJECTED: "=rejected" })
        .map(([status, words]) => ({ words, when: raw(`t.status = '${status}'`) })),
    ],
    also: (has, term) => {
      const n = /^(txn|je)-?0*(\d{1,9})$/.exec(term);
      if (n) return [n[1] === "txn" ? sql`t.number = ${Number(n[2])}` : sql`t."journalEntryId" IN (SELECT id FROM journal_entries WHERE "workspaceId" = ${ws} AND number = ${Number(n[2])})`];
      return [
        sql`t.id IN (SELECT l."transactionId" FROM invoice_lines l WHERE l."workspaceId" = ${ws} AND ${has(sql`concat_ws(' ', l.description, l."hsnCode", array_to_string(l.serials, ' '))`)})`,
        sql`t."journalEntryId" IN (SELECT l."journalEntryId" FROM journal_lines l WHERE l."workspaceId" = ${ws} AND l."accountId" IN (SELECT a.id FROM accounts a WHERE a."workspaceId" = ${ws} AND ${has(sql`concat_ws(' ', a.name, a.code, a.gstin)`)}))`,
        sql`t.id IN (SELECT x."transactionId" FROM transaction_dimensions x JOIN reporting_dimensions r ON r.id = x."dimensionId" WHERE r."workspaceId" = ${ws} AND ${has(sql`r.name`)})`,
        sql`t.id IN (SELECT e."transactionId" FROM gst_e_documents e WHERE e."workspaceId" = ${ws} AND ${has(sql`concat_ws(' ', e.irn, e."ackNo", e."ewbNo", e."vehicleNo", e."transporterName")`)})`,
      ];
    },
    dated: true,
  });

  if (may("REPORTS_VIEW")) {
    // Postings with no voucher of their own; the rest are found as their vouchers above.
    out.push({
      cat: "journals", what: sql`CASE j.type::text WHEN 'OPENING' THEN 'Opening balance' ELSE 'Reversal' END`, id: sql`j.id`, title: sql`j.description`,
      sub: sql`concat_ws(' · ', 'JE-' || lpad(j.number::text, greatest(4, length(j.number::text)), '0'), 'by ' || j."postedByName")`,
      path: sql`'/reports/journal?period=custom&from=' || j.date::date || '&to=' || j.date::date`,
      day: sql`j.date`, amount: sql`j."totalDebit"`, number: sql`j.number`, by: sql`j."postedById"`, dated: true,
      from: sql`journal_entries j WHERE j."workspaceId" = ${ws} AND j.type IN ('OPENING','REVERSAL')`,
      text: sql`concat_ws(' ', j.description, j.reference, 'je-' || lpad(j.number::text, greatest(4, length(j.number::text)), '0'))`,
      kind: [{ words: "journals" }, { words: "opening balance", when: sql`j.type = 'OPENING'` }, { words: "=reversal =reversed", when: sql`j.type = 'REVERSAL'` }],
    });
    // Bills with something left to pay, worked out as openBills() does.
    out.push({
      cat: "bills", what: sql`CASE o.kind WHEN 'LIABILITY' THEN 'To pay' ELSE 'To collect' END`, id: sql`md5(o."accountId" || o."refNo")`, title: sql`o."refNo"`,
      sub: sql`concat_ws(' · ', o.party, 'due ' || ${day("o.due")})`, path: all ? sql`coalesce('/transactions/' || o.txn, '/accounts/' || o."accountId")` : sql`'/accounts/' || o."accountId"`,
      day: wants("due") || wants("overdue") ? sql`o.due` : sql`o.made`, amount: sql`o.pending`, status: sql`CASE WHEN o.due < ${today}::date THEN 'OVERDUE' END`, dated: true,
      from: sql`(SELECT b."accountId", b."refNo", a.name AS party, a.type::text AS kind,
          min(coalesce(x.date, b."billDate", b."openingDate")) FILTER (WHERE b.type = 'NEW_REF') AS made, min(b."dueDate") FILTER (WHERE b.type = 'NEW_REF') AS due,
          max(b."transactionId") FILTER (WHERE b.type = 'NEW_REF') AS txn, sum(CASE WHEN b.type = 'NEW_REF' THEN b.amount ELSE -b.amount END) AS pending
        FROM bill_allocations b JOIN accounts a ON a.id = b."accountId" LEFT JOIN transactions x ON x.id = b."transactionId" LEFT JOIN journal_entries r ON r.id = x."reversalEntryId"
        WHERE b."workspaceId" = ${ws} AND b.type IN ('NEW_REF','AGST_REF')
          AND CASE WHEN x.id IS NULL THEN b."openingDate" <= ${today}::date ELSE x.status IN ('POSTED','REVERSED') AND x.date <= ${today}::date AND (r.id IS NULL OR r.date > ${today}::date) END
        GROUP BY b."accountId", b."refNo", a.name, a.type HAVING sum(CASE WHEN b.type = 'NEW_REF' THEN b.amount ELSE -b.amount END) > 0) o WHERE true`,
      text: sql`concat_ws(' ', o."refNo", o.party)`,
      kind: [
        { words: "bills outstanding unpaid pending due dues balance" }, { words: "receivable collect", when: sql`o.kind <> 'LIABILITY'` },
        { words: "payable", when: sql`o.kind = 'LIABILITY'` }, { words: "overdue late", when: sql`o.due < ${today}::date` },
      ],
    });
  }

  if (all) {
    // Something on it is still to be delivered, received or invoiced, counted as takenQuantities() does.
    const stillOpen = sql`(d.status = 'OPEN' AND EXISTS (SELECT 1 FROM trade_document_lines l WHERE l."documentId" = d.id AND l.quantity >
      coalesce((SELECT sum(n.quantity) FROM trade_document_lines n JOIN trade_documents o ON o.id = n."documentId" WHERE n."sourceLineId" = l.id AND o.status <> 'CANCELLED'), 0)
      + coalesce((SELECT sum(n.quantity) FROM invoice_lines n JOIN transactions x ON x.id = n."transactionId" WHERE n."sourceLineId" = l.id AND x.status NOT IN ('REVERSED','REJECTED')), 0)))`;
    out.push({
      cat: "orders", what: sql`CASE d.kind WHEN 'QUOTATION' THEN 'Quotation' WHEN 'SALES_ORDER' THEN 'Sales order' WHEN 'DELIVERY_NOTE' THEN 'Delivery note' WHEN 'PURCHASE_ORDER' THEN 'Purchase order' ELSE 'Receipt note' END`,
      id: sql`d.id`, title: sql`d.number`, sub: sql`concat_ws(' · ', d."partyName", nullif(d.reference, ''), 'by ' || d."createdByName")`, path: sql`'/orders/' || d.id`,
      day: sql`d.date`, amount: sql`d."totalAmount"`, status: sql`d.status`, by: sql`d."createdById"`, dated: true,
      from: sql`trade_documents d WHERE d."workspaceId" = ${ws}`,
      text: sql`concat_ws(' ', d.number, d."partyName", d."partyGstin", d.reference, d.notes, d."shipToName", d."createdByName")`, tags: sql`nullif(d.status, 'OPEN')`,
      kind: [
        { words: "=pending =open", when: stillOpen },
        { words: "quotation quote estimate proforma", when: sql`d.kind = 'QUOTATION'` }, { words: "sales orders so", when: sql`d.kind = 'SALES_ORDER'` },
        { words: "delivery notes challan dispatch", when: sql`d.kind = 'DELIVERY_NOTE'` }, { words: "purchase orders po", when: sql`d.kind = 'PURCHASE_ORDER'` },
        { words: "receipt notes goods grn", when: sql`d.kind = 'RECEIPT_NOTE'` },
      ],
      also: (has) => [sql`d.id IN (SELECT l."documentId" FROM trade_document_lines l WHERE l."workspaceId" = ${ws} AND ${has(sql`concat_ws(' ', l.description, l."hsnCode")`)})`],
    });
    out.push({
      cat: "recurring", what: "Recurring invoice", id: sql`r.id`, title: sql`r.name`, sub: sql`concat_ws(' · ', p.name, 'next on ' || ${day('r."nextDate"')})`, path: sql`'/billing/recurring/' || r.id`,
      day: sql`r."nextDate"`, status: sql`r.status`, by: sql`r."createdById"`,
      from: sql`recurring_invoices r JOIN accounts p ON p.id = r."partyId" WHERE r."workspaceId" = ${ws}`,
      text: sql`concat_ws(' ', r.name, p.name)`, tags: sql`r.status`, kind: [{ words: "recurring repeating invoice" }],
    });
    out.push({
      cat: "cheques", what: sql`CASE q.direction WHEN 'ISSUED' THEN 'Cheque issued' ELSE 'Cheque received' END`, id: sql`q.id`, title: sql`concat_ws(' · ', q.number, q.payee)`,
      sub: sql`concat_ws(' · ', b.name, nullif(q."drawnOn", ''), nullif(q."billRef", ''))`, path: sql`'/cheques?status=' || q.status || '&dir=' || q.direction`,
      day: sql`q."chequeDate"`, amount: sql`q.amount`, status: sql`q.status`, by: sql`q."createdById"`, dated: true,
      from: sql`cheques q JOIN accounts b ON b.id = q."bankAccountId" JOIN accounts p ON p.id = q."partyAccountId" WHERE q."workspaceId" = ${ws}`,
      text: sql`concat_ws(' ', q.number, q.payee, p.name, b.name, q."drawnOn", q."billRef", q.narration, q.reason)`, tags: sql`replace(q.status, '_', ' ')`,
      kind: [{ words: "cheque check" }, { words: "issued", when: sql`q.direction = 'ISSUED'` }, { words: "received", when: sql`q.direction = 'RECEIVED'` }, { words: "post dated postdated", when: sql`q.status = 'PDC'` }],
    });
    out.push({
      cat: "supplierpayments", what: "Supplier payment", id: sql`p.id`, title: sql`p.number`,
      sub: sql`concat_ws(' · ', 'from ' || a.name, nullif(p.remarks, ''), 'by ' || p."createdByName")`, path: sql`'/supplier-payments/' || p.id`,
      day: sql`p."payDate"`, amount: sql`p.total`, counts: sql`p.total`, by: sql`p."createdById"`, dated: true,
      from: sql`supplier_payments p JOIN accounts a ON a.id = p."accountId" WHERE p."workspaceId" = ${ws}`,
      text: sql`concat_ws(' ', p.number, p.remarks, a.name, p."createdByName")`, kind: [{ words: "supplier vendor payments paid" }],
      also: (has) => [sql`p.id IN (SELECT l."paymentId" FROM supplier_payment_lines l JOIN accounts s ON s.id = l."partyId" WHERE s."workspaceId" = ${ws} AND ${has(sql`s.name`)})`],
    });
    out.push({
      cat: "tds", what: sql`CASE e.kind WHEN 'TCS' THEN 'TCS' WHEN 'TDS' THEN 'TDS' ELSE 'TDS by customer' END`, id: sql`e.id`, title: sql`e."partyName"`,
      sub: sql`concat_ws(' · ', s.name, e.rate::float8 || '%', e.pan)`, path: sql`'/transactions/' || e."transactionId"`,
      day: sql`e.date`, amount: sql`e.amount`, dated: true,
      from: sql`tds_entries e LEFT JOIN tds_sections s ON s.id = e."sectionId" WHERE e."workspaceId" = ${ws}`,
      text: sql`concat_ws(' ', e."partyName", e.pan, s.name, s.section, s."oldSection", e.note)`,
      kind: [{ words: "tax" }, { words: "tds deducted", when: sql`e.kind <> 'TCS'` }, { words: "tcs collected", when: sql`e.kind = 'TCS'` }],
    });
    out.push({
      cat: "tds", what: sql`h.kind || ' deposit'`, id: sql`h.id`, title: sql`'Challan ' || h."serialNo"`, sub: sql`concat_ws(' · ', 'BSR ' || h."bsrCode", 'by ' || h."createdByName")`, path: sql`'/transactions/' || h."transactionId"`,
      day: sql`h.date`, amount: sql`h.tax + h.interest + h.fee`, by: sql`h."createdById"`, dated: true,
      from: sql`tds_challans h WHERE h."workspaceId" = ${ws}`, text: sql`concat_ws(' ', h."serialNo", h."bsrCode")`,
      kind: [{ words: "tax challan deposit" }, { words: "tds", when: sql`h.kind = 'TDS'` }, { words: "tcs", when: sql`h.kind = 'TCS'` }],
    });
    out.push({
      cat: "gst", what: "GST payment", id: sql`h.id`, title: sql`'Challan ' || h.cpin`, sub: sql`concat_ws(' · ', g.gstin, 'by ' || h."createdByName")`, path: sql`'/transactions/' || h."transactionId"`,
      day: sql`h.date`, amount: sql`h.total`, by: sql`h."createdById"`, dated: true,
      from: sql`gst_challans h JOIN gst_registrations g ON g.id = h."registrationId" WHERE h."workspaceId" = ${ws}`, text: sql`concat_ws(' ', h.cpin, h.cin, g.gstin)`, kind: [{ words: "gst tax challan payments paid" }],
    });
    out.push({
      cat: "gst", what: "GST return", id: sql`f.id`, title: sql`'GSTR-3B for ' || f.period`, sub: sql`concat_ws(' · ', g.gstin, 'ARN ' || f.arn, 'by ' || f."createdByName")`, path: sql`'/gst/payment'::text`,
      day: sql`f."filedOn"`, status: sql`f.status`, by: sql`f."createdById"`, dated: true,
      from: sql`gst_returns f JOIN gst_registrations g ON g.id = f."registrationId" WHERE f."workspaceId" = ${ws}`, text: sql`concat_ws(' ', f.arn, f.period, g.gstin)`, tags: sql`f.status`, kind: [{ words: "gst return gstr gstr-3b" }],
    });
    out.push({
      cat: "gst", what: "Bill of entry", id: sql`i.id`, title: sql`'Bill of entry ' || i.number`, sub: sql`concat_ws(' · ', 'port ' || i."portCode", 'by ' || i."createdByName")`, path: sql`'/transactions/' || i."transactionId"`,
      day: sql`i.date`, amount: sql`i."assessableValue"`, by: sql`i."createdById"`, dated: true,
      from: sql`bills_of_entry i WHERE i."workspaceId" = ${ws}`, text: sql`concat_ws(' ', i.number, i."portCode")`, kind: [{ words: "gst import customs duty bill entry" }],
    });
    out.push({
      cat: "gst", what: sql`CASE WHEN e."ewbNo" IS NULL THEN 'E-invoice' ELSE 'E-way bill' END`, id: sql`e."transactionId"`, title: sql`concat_ws(' · ', x."invoiceNumber", x."partyName")`,
      sub: sql`concat_ws(' · ', 'e-way bill ' || e."ewbNo", 'IRN ' || left(e.irn, 12) || '…', e."vehicleNo")`, path: sql`'/transactions/' || e."transactionId"`,
      day: sql`x.date`, amount: sql`x.amount`, currency: sql`x.currency`, dated: true,
      from: sql`gst_e_documents e JOIN transactions x ON x.id = e."transactionId" WHERE e."workspaceId" = ${ws} AND (e.irn IS NOT NULL OR e."ewbNo" IS NOT NULL)`,
      text: sql`concat_ws(' ', x."invoiceNumber", x."partyName", e.irn, e."ackNo", e."ewbNo", e."vehicleNo", e."transporterName")`,
      kind: [{ words: "gst" }, { words: "e-invoice einvoice e invoice irn", when: sql`e.irn IS NOT NULL` }, { words: "e-way eway e way waybill ewaybill bills", when: sql`e."ewbNo" IS NOT NULL` }],
    });
  }
  if (may("REPORTS_VIEW", "TRANSACTION_VIEW")) out.push({
    cat: "gst", what: "In GSTR-2B", id: sql`g.id`, title: sql`concat_ws(' · ', g.number, g."supplierName")`, sub: sql`concat_ws(' · ', g."supplierGstin", 'return month ' || i.period)`,
    path: sql`'/gst/2b?month=' || i.period || '&registration=' || i."registrationId"`, day: sql`g.date`, amount: sql`g.value`, dated: true,
    from: sql`gstr2b_rows g JOIN gstr2b_imports i ON i.id = g."importId" WHERE g."workspaceId" = ${ws}`, text: sql`concat_ws(' ', g.number, g."supplierName", g."supplierGstin")`, kind: [{ words: "gst gstr gstr-2b 2b" }],
  });
  if (may("REPORTS_VIEW", "SETTINGS_MANAGE", "DATA_EXPORT")) out.push({
    cat: "gst", what: "GST registration", id: sql`g.id`, title: sql`g.gstin::text`, sub: sql`g."legalName"`, path: sql`'/gst'::text`, day: sql`NULL::date`, added: true,
    from: sql`gst_registrations g WHERE g."workspaceId" = ${ws}`, text: sql`concat_ws(' ', g.gstin, g."legalName")`, kind: [{ words: "gst gstin registration" }],
  });

  // Claims: reviewers see every claim that was sent, employees their own.
  if (all || employeeId) {
    const own = intent.mine || !all;
    if (!own || employeeId) out.push({
      cat: "claims", what: "Expense claim", id: sql`k.id`, title: sql`k.number || ' · ' || k.title`, sub: sql`e.name`, path: own ? sql`'/me/claims/' || k.id` : sql`'/claims/' || k.id`,
      day: sql`coalesce(k."submittedAt", k."createdAt")::date`, amount: sql`k.total`, counts: sql`k.total`, status: sql`k.status`, by: sql`${me}::text`, dated: true,
      from: sql`expense_claims k JOIN employees e ON e.id = k."employeeId" WHERE k."workspaceId" = ${ws} AND ${own ? sql`k."employeeId" = ${employeeId}` : sql`k.status <> 'DRAFT'`}`,
      text: sql`concat_ws(' ', k.number, k.title, e.name)`, tags: sql`k.status`, kind: [{ words: "expense claim reimbursement" }, { words: "=pending =waiting", when: sql`k.status = 'SUBMITTED'` }],
      also: (has) => [sql`k.id IN (SELECT l."claimId" FROM expense_claim_lines l JOIN expense_claims o ON o.id = l."claimId" WHERE o."workspaceId" = ${ws} AND ${has(sql`l.description`)})`],
    });
  }

  // ───────── Names: people, ledgers, items
  if (may("ACCOUNTS_MANAGE", "REPORTS_VIEW")) {
    out.push({
      cat: sql`CASE a."partyType" WHEN 'DEBTOR' THEN 'customers' WHEN 'CREDITOR' THEN 'suppliers' ELSE 'ledgers' END`, what: "Ledger", id: sql`a.id`, title: sql`a.name`,
      sub: sql`concat_ws(' · ', a.code, g.name, a.gstin, 'account ending ' || a."accountNumberLast4")`, path: sql`'/accounts/' || a.id`, day: added("a"), added: true, status: sql`CASE WHEN NOT a."isActive" THEN 'CLOSED' END`,
      from: sql`accounts a LEFT JOIN account_groups g ON g.id = a."groupId" WHERE a."workspaceId" = ${ws}`,
      text: sql`concat_ws(' ', a.name, a.code, a.description, a."bankName", a."accountNumberLast4", a.gstin, a.pan, a.email, a.phone, a.state, a.address)`,
      tags: sql`concat_ws(' ', g.name, replace(a.subtype, '_', ' '), a.type::text)`,
      kind: [{ words: "ledger account" }, { words: "customer debtor party", when: sql`a."partyType" = 'DEBTOR'` }, { words: "supplier vendor creditor party", when: sql`a."partyType" = 'CREDITOR'` }],
    });
    out.push({
      cat: "ledgers", what: "Ledger group", id: sql`g.id`, title: sql`g.name`, sub: sql`concat_ws(' · ', g.code, initcap(g.nature::text))`, path: sql`'/accounts'::text`, day: added("g"), added: true,
      from: sql`account_groups g WHERE g."workspaceId" = ${ws}`, text: sql`concat_ws(' ', g.name, g.code)`, kind: [{ words: "ledger account groups" }],
    });
    out.push({
      cat: "assets", what: "Fixed asset", id: sql`f.id`, title: sql`f.name`, sub: sql`concat_ws(' · ', f.code, a.name, nullif(f.location, ''), nullif(f.supplier, ''))`, path: sql`'/assets/' || f.id`,
      day: sql`f."purchaseDate"`, amount: sql`f.cost`, counts: sql`f.cost`, status: sql`CASE WHEN f."disposedOn" IS NOT NULL THEN coalesce(f."disposalKind", 'DISPOSED') END`, by: sql`f."createdById"`,
      from: sql`fixed_assets f JOIN accounts a ON a.id = f."accountId" WHERE f."workspaceId" = ${ws}`,
      text: sql`concat_ws(' ', f.name, f.code, f.location, f."serialNumber", f.supplier, f."billNumber", f.note, a.name)`, kind: [{ words: "fixed assets machinery equipment" }],
    });
    out.push({
      cat: "banking", what: "Reconciliation", id: sql`r.id`, title: sql`a.name`, sub: sql`concat_ws(' · ', 'books ' || r."bookBalance", 'by ' || r."completedByName")`, path: sql`'/accounts/' || a.id || '?tab=reconcile'`,
      day: sql`r."statementDate"`, amount: sql`r."statementBalance"`, by: sql`r."completedById"`, dated: true,
      from: sql`reconciliations r JOIN accounts a ON a.id = r."accountId" WHERE r."workspaceId" = ${ws}`, text: sql`concat_ws(' ', a.name, r."completedByName")`, kind: [{ words: "bank reconciliation reconcile" }],
    });
  }
  if (may("ACCOUNTS_MANAGE")) {
    for (const [cat, table, words] of [["customers", "customers", "customer party contact"], ["suppliers", "vendors", "supplier vendor party contact"]] as const) out.push({
      cat, what: "Contact", id: sql`k.id`, title: sql`k.name`, sub: sql`concat_ws(' · ', nullif(k.email, ''), nullif(k.phone, ''), nullif(k."taxId", ''))`, path: lit(`/contacts?tab=${cat === "customers" ? "customer" : "vendor"}`), day: added("k"), added: true,
      from: sql`${raw(table)} k WHERE k."workspaceId" = ${ws}`, text: sql`concat_ws(' ', k.name, k.email, k.phone, k."taxId")`, kind: [{ words }],
    });
    out.push({
      cat: "categories", what: sql`initcap(c.kind::text)`, id: sql`c.id`, title: sql`c.name`, sub: sql`'posts to ' || a.name`, path: sql`'/categories'::text`, day: added("c"), added: true, status: sql`CASE WHEN NOT c."isActive" THEN 'CLOSED' END`,
      from: sql`account_categories c JOIN accounts a ON a.id = c."accountId" WHERE c."workspaceId" = ${ws}`, text: sql`concat_ws(' ', c.name, array_to_string(c.keywords, ' '), a.name)`, tags: sql`c.kind::text`, kind: [{ words: "category categories" }],
    });
    out.push({
      cat: "banking", what: sql`CASE WHEN l.amount < 0 THEN 'Money out' ELSE 'Money in' END`, id: sql`l.id`, title: sql`l.description`, sub: sql`concat_ws(' · ', a.name, nullif(l.reference, ''))`, path: sql`'/banking/' || l."statementId"`,
      day: sql`l.date`, amount: sql`l.amount`, status: sql`l.status`, dated: true,
      from: sql`bank_statement_lines l JOIN accounts a ON a.id = l."accountId" WHERE l."workspaceId" = ${ws}`, text: sql`concat_ws(' ', l.description, l.reference, a.name)`, kind: [{ words: "bank statement" }, { words: "unmatched", when: sql`l.status = 'UNMATCHED'` }],
    });
    out.push({
      cat: "banking", what: "Statement file", id: sql`s.id`, title: sql`s."fileName"`, sub: sql`concat_ws(' · ', a.name, ${day('s."fromDate"')} || ' to ' || ${day('s."toDate"')}, 'by ' || s."createdByName")`, path: sql`'/banking/' || s.id`,
      day: added("s"), amount: sql`s."closingBalance"`, by: sql`s."createdById"`, dated: true,
      from: sql`bank_statements s JOIN accounts a ON a.id = s."accountId" WHERE s."workspaceId" = ${ws}`, text: sql`concat_ws(' ', s."fileName", a.name)`, kind: [{ words: "bank statement" }],
    });
  }

  // ───────── Stock
  if (may("REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE")) {
    out.push({
      cat: "stock", what: "Stock item", id: sql`i.id`, title: sql`i.name`, sub: sql`concat_ws(' · ', nullif(i.sku, ''), g.name, 'HSN ' || nullif(i."hsnCode", ''), 'sells at ' || i."salesRate"::float8 || ' / ' || i.unit)`, path: sql`'/inventory/items/' || i.id`, day: added("i"), added: true, status: sql`CASE WHEN NOT i."isActive" THEN 'CLOSED' END`,
      from: sql`stock_items i LEFT JOIN stock_groups g ON g.id = i."groupId" WHERE i."workspaceId" = ${ws}`, text: sql`concat_ws(' ', i.name, i.sku, i.barcode, i."hsnCode", g.name)`, kind: [{ words: "stock items products goods inventory materials" }],
    });
    for (const [table, what, path, words] of [["stock_groups", "Stock group", "/inventory/items", "stock groups"], ["godowns", "Godown", "/inventory/godowns", "godown warehouse location"], ["price_levels", "Price list", "/inventory/prices", "price list level rates"]]) out.push({
      cat: "stock", what, id: sql`g.id`, title: sql`g.name`, sub: lit(""), path: lit(path), day: added("g"), added: true, from: sql`${raw(table)} g WHERE g."workspaceId" = ${ws}`, text: sql`g.name`, kind: [{ words }],
    });
    out.push({
      cat: "stock", what: "Bill of materials", id: sql`b.id`, title: sql`b.name`, sub: sql`'makes ' || b.quantity::float8 || ' ' || i.unit || ' of ' || i.name`, path: may("ACCOUNTS_MANAGE") ? sql`'/inventory/bom/' || b.id` : lit("/inventory/bom"), day: added("b"), added: true,
      from: sql`bills_of_materials b JOIN stock_items i ON i.id = b."itemId" WHERE b."workspaceId" = ${ws}`, text: sql`concat_ws(' ', b.name, b.notes, i.name)`, kind: [{ words: `materials bom recipe manufacture${wants("material") ? " bills" : ""}` }],
    });
    if (may("REPORTS_VIEW")) out.push({
      cat: "stock", what: "Batch", id: sql`b.id`, title: sql`b.number`, sub: sql`concat_ws(' · ', i.name, 'expires ' || ${day('b."expiryDate"')})`, path: sql`'/inventory/items/' || i.id`, day: wants("expiry") || wants("expiring") ? sql`b."expiryDate"` : added("b"), added: !(wants("expiry") || wants("expiring")),
      from: sql`stock_batches b JOIN stock_items i ON i.id = b."itemId" WHERE b."workspaceId" = ${ws}`, text: sql`concat_ws(' ', b.number, i.name)`, kind: [{ words: "batch lots expiry expiring" }],
    });
    out.push({
      cat: "stockmoves", what: sql`CASE j.kind WHEN 'JOB_OUT' THEN 'Sent for job work' WHEN 'JOB_IN' THEN 'Back from job work' ELSE 'Stock ' || lower(j.kind) END`, id: sql`j.id`, title: sql`concat_ws(' · ', j.number, nullif(j.narration, ''))`,
      sub: sql`concat_ws(' · ', p.name, 'by ' || j."createdByName")`, path: sql`CASE j.kind WHEN 'JOB_OUT' THEN '/inventory/job-work/' || j.id WHEN 'JOB_IN' THEN '/inventory/job-work/' || coalesce(j."sourceId", j.id) ELSE '/inventory/journal/' || j.id END`,
      day: sql`j.date`, status: sql`nullif(j.status, 'POSTED')`, by: sql`j."createdById"`, dated: true,
      from: sql`stock_journals j LEFT JOIN accounts p ON p.id = j."partyId" WHERE j."workspaceId" = ${ws}`, text: sql`concat_ws(' ', j.number, j.narration, p.name, j."workerChallan")`, tags: sql`nullif(j.status, 'POSTED')`,
      kind: [{ words: "stock inventory journals" }, { words: "transfers", when: sql`j.kind = 'TRANSFER'` }, { words: "adjustment", when: sql`j.kind = 'ADJUSTMENT'` }, { words: "manufacture production made", when: sql`j.kind = 'MANUFACTURE'` }, { words: "job work jobwork challan", when: sql`j.kind LIKE 'JOB%'` }],
      also: (has) => [sql`j.id IN (SELECT l."journalId" FROM stock_journal_lines l JOIN stock_items i ON i.id = l."itemId" WHERE l."workspaceId" = ${ws} AND ${has(sql`concat_ws(' ', i.name, i.sku)`)})`],
    });
    out.push({
      cat: "stockmoves", what: "Stock count", id: sql`n.id`, title: sql`concat_ws(' · ', n.number, g.name)`, sub: sql`concat_ws(' · ', nullif(n.note, ''), 'by ' || n."createdByName")`, path: sql`'/inventory/counts/' || n.id`,
      day: sql`n.date`, status: sql`n.status`, by: sql`n."createdById"`, dated: true,
      from: sql`stock_counts n JOIN godowns g ON g.id = n."godownId" WHERE n."workspaceId" = ${ws}`, text: sql`concat_ws(' ', n.number, n.note, g.name)`, tags: sql`n.status`, kind: [{ words: "stock count physical" }],
    });
  }

  // ───────── Payroll
  if (may("PAYROLL_MANAGE")) {
    out.push({
      cat: "payroll", what: "Employee", id: sql`e.id`, title: sql`e.name`, sub: sql`concat_ws(' · ', e.code, nullif(e.designation, ''), nullif(e.department, ''))`, path: sql`'/payroll/employees?edit=' || e.id`, day: added("e"), added: true, status: sql`CASE WHEN NOT e."isActive" THEN 'LEFT' END`,
      from: sql`employees e WHERE e."workspaceId" = ${ws}`, text: sql`concat_ws(' ', e.name, e.code, e.designation, e.department, e.pan, e.uan, e."esiNumber", e.email)`, kind: [{ words: "employee staff worker payroll" }],
    });
    out.push({
      cat: "payroll", what: "Pay run", id: sql`r.id`, title: sql`'Payroll for ' || to_char(r.month, 'FMMonth YYYY')`, sub: sql`concat_ws(' · ', (SELECT count(*) FROM pay_run_lines l WHERE l."payRunId" = r.id) || ' employees', 'by ' || r."createdByName")`, path: sql`'/payroll/' || r.id`,
      day: sql`r.month`, amount: sql`(SELECT sum(l.net) FROM pay_run_lines l WHERE l."payRunId" = r.id)`, status: sql`r.status`, by: sql`r."createdById"`, dated: true,
      from: sql`pay_runs r WHERE r."workspaceId" = ${ws}`, text: sql`to_char(r.month, 'FMMonth YYYY')`, tags: sql`r.status`, kind: [{ words: "payroll pay run salary salaries wages payslip" }],
      also: (has) => [sql`r.id IN (SELECT l."payRunId" FROM pay_run_lines l JOIN pay_runs o ON o.id = l."payRunId" WHERE o."workspaceId" = ${ws} AND ${has(sql`concat_ws(' ', l.name, l.code)`)})`],
    });
    out.push({
      cat: "payroll", what: "Leave request", id: sql`q.id`, title: sql`e.name`, sub: sql`concat_ws(' · ', y.name, ${day('q."fromDate"')} || CASE WHEN q."toDate" > q."fromDate" THEN ' to ' || ${day('q."toDate"')} ELSE '' END, nullif(q.note, ''))`, path: sql`'/payroll/attendance/requests'::text`,
      day: sql`q."fromDate"`, status: sql`q.status`, dated: true,
      from: sql`leave_requests q JOIN employees e ON e.id = q."employeeId" JOIN leave_types y ON y.id = q."leaveTypeId" WHERE q."workspaceId" = ${ws}`, text: sql`concat_ws(' ', e.name, e.code, y.name, q.note)`, tags: sql`q.status`, kind: [{ words: "leave absence requests" }],
    });
    out.push({
      cat: "payroll", what: "Holiday", id: sql`h.id`, title: sql`h.name`, sub: lit(""), path: sql`'/payroll/attendance/setup'::text`, day: sql`h.date`,
      from: sql`holidays h WHERE h."workspaceId" = ${ws}`, text: sql`h.name`, kind: [{ words: "holiday" }],
    });
  }

  // ───────── Plans, reminders, files
  if (may("REPORTS_VIEW")) {
    out.push({
      cat: "projects", what: sql`d.kind`, id: sql`d.id`, title: sql`d.name`, sub: lit(""), path: sql`'/dimensions?kind=' || replace(d.kind, ' ', '%20')`, day: sql`NULL::date`, added: true,
      from: sql`reporting_dimensions d WHERE d."workspaceId" = ${ws}`, text: sql`d.name`, tags: sql`d.kind`, kind: [{ words: "center", when: sql`d.kind = 'Cost centre'` }],
    });
    out.push({
      cat: "projects", what: "Budget", id: sql`b."accountId" || b.month`, title: sql`a.name`, sub: sql`'budget for ' || to_char(b.month, 'FMMonth YYYY')`, path: sql`'/planning?month=' || to_char(b.month, 'YYYY-MM')`, day: sql`b.month`, amount: sql`b.amount`, dated: true,
      from: sql`monthly_budgets b JOIN accounts a ON a.id = b."accountId" WHERE a."workspaceId" = ${ws}`, text: sql`a.name`, kind: [{ words: "budget target plan" }],
    });
    out.push({
      cat: "projects", what: "Monthly schedule", id: sql`s.id`, title: sql`s.name`, sub: sql`d.name || ' from ' || c.name || ' · ' || s.generated || ' of ' || s.occurrences || ' made'`, path: sql`'/planning'::text`, day: sql`s."firstDate"`, amount: sql`s.amount`,
      from: sql`monthly_schedules s JOIN accounts d ON d.id = s."debitId" JOIN accounts c ON c.id = s."creditId" WHERE s."workspaceId" = ${ws}`, text: sql`concat_ws(' ', s.name, d.name, c.name)`, kind: [{ words: "schedule monthly recurring emi" }],
    });
    out.push({
      cat: "collections", what: "Reminder", id: sql`r.id`, title: sql`a.name`, sub: sql`concat_ws(' · ', 'to ' || r."toEmail", r.bills || ' bills', 'by ' || r."sentByName")`, path: sql`'/collections'::text`, day: added("r"), amount: sql`r.overdue`, status: sql`r.status`, by: sql`r."sentById"`, dated: true,
      from: sql`payment_reminders r JOIN accounts a ON a.id = r."accountId" WHERE r."workspaceId" = ${ws}`, text: sql`concat_ws(' ', a.name, r."toEmail")`, tags: sql`r.status`, kind: [{ words: "reminder overdue collections" }],
    });
    out.push({
      cat: "collections", what: "Interest charged", id: sql`i.id`, title: sql`a.name`, sub: sql`${day('i."fromDate"')} || ' to ' || ${day('i."toDate"')}`, path: sql`'/collections/interest'::text`, day: sql`i."toDate"`, amount: sql`i.amount`, by: sql`i."createdById"`, dated: true,
      from: sql`interest_charges i JOIN accounts a ON a.id = i."accountId" WHERE i."workspaceId" = ${ws}`, text: sql`a.name`, kind: [{ words: "interest" }],
    });
  }
  out.push({
    cat: "files", what: "Attachment", id: sql`f.id`, title: sql`f.name`, sub: sql`concat_ws(' · ', 'TXN-' || lpad(x.number::text, greatest(4, length(x.number::text)), '0'), x.description)`, path: sql`'/transactions/' || x.id`, day: added("f"), by: sql`x."createdById"`, dated: true,
    from: sql`transaction_documents f JOIN transactions x ON x.id = f."transactionId" WHERE x."workspaceId" = ${ws} ${all ? empty : sql`AND x."createdById" = ${me}`}`, text: sql`concat_ws(' ', f.name, x.description)`, kind: [{ words: "attachment attached file document" }],
  });
  if (may("TRANSACTION_CREATE")) out.push({
    cat: "files", what: "Bill to enter", id: sql`b.id`, title: sql`b.name`, sub: sql`'by ' || b."createdByName"`, path: all ? sql`'/billing/scan/' || b.id` : lit("/billing/scan"), day: added("b"), by: sql`b."createdById"`, dated: true,
    from: sql`bill_scans b WHERE b."workspaceId" = ${ws} AND b.status <> 'ENTERED' ${all ? empty : sql`AND b."createdById" = ${me}`}`, text: sql`concat_ws(' ', b.name, b.reading::text)`, kind: [{ words: "bills scan photo file waiting" }],
  });

  // ───────── Administration
  if (may("USERS_MANAGE")) {
    out.push({
      cat: "people", what: "User", id: sql`m.id`, title: sql`u.name`, sub: sql`concat_ws(' · ', u.email, r.name, nullif(m.department, ''))`, path: sql`'/users?tab=members'::text`, day: added("m"), added: true, status: sql`nullif(m.status::text, 'ACTIVE')`,
      from: sql`workspace_memberships m JOIN users u ON u.id = m."userId" JOIN roles r ON r.id = m."roleId" WHERE m."workspaceId" = ${ws}`, text: sql`concat_ws(' ', u.name, u.email, r.name, m.department, m."employeeId")`, tags: sql`m.status::text`, kind: [{ words: "users members people" }],
    });
    out.push({
      cat: "people", what: "Role", id: sql`r.id`, title: sql`r.name`, sub: sql`coalesce(r.description, '')`, path: sql`'/users?tab=roles'::text`, day: added("r"), added: true,
      from: sql`roles r WHERE r."workspaceId" = ${ws}`, text: sql`concat_ws(' ', r.name, r.description)`, kind: [{ words: "roles permission" }],
    });
    out.push({
      cat: "people", what: "Invitation", id: sql`i.id`, title: sql`i.name`, sub: sql`concat_ws(' · ', i.email, 'by ' || i."invitedByName")`, path: sql`'/users?tab=invitations'::text`, day: added("i"), status: sql`i.status::text`, by: sql`i."invitedById"`, dated: true,
      from: sql`workspace_invitations i WHERE i."workspaceId" = ${ws}`, text: sql`concat_ws(' ', i.name, i.email, i.department)`, tags: sql`i.status::text`, kind: [{ words: "invitations invited" }],
    });
  }
  if (may("DATA_IMPORT")) out.push({
    cat: "data", what: "Import", id: sql`j.id`, title: sql`j."fileName"`, sub: sql`concat_ws(' · ', j."importedCount" || ' of ' || j."totalRecords" || ' records', 'by ' || j."importedByName")`, path: sql`'/import'::text`, day: added("j"), status: sql`j.status::text`, by: sql`j."importedById"`, dated: true,
    from: sql`import_jobs j WHERE j."workspaceId" = ${ws}`, text: sql`concat_ws(' ', j."fileName", j."importedByName")`, tags: sql`j.status::text`, kind: [{ words: "import" }],
  });
  if (may("DATA_EXPORT")) out.push({
    cat: "data", what: "Export", id: sql`j.id`, title: sql`j."fileName"`, sub: sql`concat_ws(' · ', j."adapterKey", j."recordCount" || ' records', 'by ' || j."createdByName")`, path: sql`'/export'::text`, day: added("j"), status: sql`j.status::text`, by: sql`j."createdById"`, dated: true,
    from: sql`export_jobs j WHERE j."workspaceId" = ${ws}`, text: sql`concat_ws(' ', j."fileName", j."adapterKey", j."createdByName")`, tags: sql`j.status::text`, kind: [{ words: "export" }],
  });
  if (may("SETTINGS_MANAGE")) out.push({
    cat: "data", what: "Integration", id: sql`m.id`, title: sql`a.name`, sub: sql`concat_ws(' · ', m."adapterKey", m."externalCode", m."externalName")`, path: sql`'/integrations'::text`, day: sql`m."updatedAt"::date`, added: true,
    from: sql`integration_account_mappings m JOIN accounts a ON a.id = m."accountId" WHERE m."workspaceId" = ${ws}`, text: sql`concat_ws(' ', a.name, m."adapterKey", m."externalCode", m."externalName")`, kind: [{ words: "integration mapping" }],
  });
  if (may("AUDIT_VIEW")) out.push({
    cat: "audit", what: "Audit", id: sql`v.id`, title: sql`initcap(replace(CASE WHEN v.action LIKE v."entityType" || '%' THEN v.action ELSE v."entityType" || ' ' || v.action END, '_', ' '))`, sub: sql`concat_ws(' · ', 'by ' || v."actorName", nullif(v.reason, ''))`,
    path: sql`'/audit?entity=' || v."entityType" || '&action=' || v.action || '&from=' || ${added("v")} || '&to=' || ${added("v")}`, day: added("v"), by: sql`v."actorUserId"`, dated: true,
    from: sql`audit_events v WHERE v."workspaceId" = ${ws}`, text: sql`concat_ws(' ', v."actorName", v.reason)`, tags: sql`replace(v."entityType" || ' ' || v.action, '_', ' ')`, kind: [{ words: "audit history" }],
  });
  return out;
}

/** The source as a SELECT of the records that answer the question, or null when none of them can. */
function answers(s: Source, intent: SearchIntent, me: string, base: string, exact: string, some: boolean): Sql | null {
  const and: Sql[] = [];
  if (intent.mine) {
    if (!s.by) return null;
    and.push(sql`${s.by} = ${me}`);
  }
  if (intent.bounds.length) {
    if (!s.amount) return null;
    if (intent.currency && s.currency) and.push(sql`${s.currency} = ${intent.currency}`);
    else if (intent.currency && base !== intent.currency) return null;
    for (const { comparison, amount } of intent.bounds) {
      const op = comparison === "at least" ? ">=" : comparison === "at most" ? "<=" : comparison === "exactly" ? "=" : ["over", "above", "more than", "greater than"].includes(comparison) ? ">" : "<";
      and.push(sql`abs(${s.amount}) ${raw(op)} ${amount}::numeric`);
    }
  }
  if (intent.from) and.push(sql`${s.day} BETWEEN ${intent.from}::date AND ${intent.to}::date`);

  const named: Sql[] = [], inTitle: string[] = [], found: Sql[] = [];
  for (const term of intent.terms) {
    const kinds = s.kind.filter((k) => says(k.words, term));
    const whole = kinds.some((k) => !k.when);
    named.push(...(whole ? [raw("true")] : kinds.map((k) => k.when!)));
    if (whole) {
      found.push(raw("true"));
      continue;
    }
    const has = inText(term);
    const or = [...kinds.map((k) => k.when!), has(s.text)];
    if (s.tags) or.push(inTags(term)(s.tags));
    if (s.amount && /^\d{1,15}(\.\d{1,2})?$/.test(term)) or.push(term.includes(".") ? sql`abs(${s.amount}) = ${term}::numeric` : sql`trunc(abs(${s.amount})) = ${term}::numeric`);
    if (s.also) or.push(...s.also(has, term));
    found.push(sql`(${join(or, " OR ")})`);
    if (!kinds.length) inTitle.push(term);
  }
  if (some && found.length) and.push(sql`(${join(found, " OR ")})`);
  else and.push(...found.filter((f) => f.text !== "true"));
  const first = inTitle[0];
  const title = sql`lower(${s.title})`;
  // With only some of the words, the records that have more of them come first.
  const score = some && found.length ? join(found.map((f) => sql`(${f})::int`), " + ") : sql`CASE WHEN ${title} = ${exact}::text ${s.ref ? sql`OR lower(${s.ref}) = ${exact}::text` : empty} THEN 3 ${
    first && !s.dated ? sql`WHEN starts_with(${title}, ${first}::text) THEN 2 WHEN ${inTags(first)(s.title)} THEN 1` : empty} ELSE 0 END`;
  const words = (v: string | Sql) => (typeof v === "string" ? lit(v) : sql`(${v})::text`);
  return sql`SELECT ${words(s.cat)} AS cat, ${words(s.what)} AS what, ${s.id} AS id, ${s.title} AS title, ${s.sub} AS sub,
    ${s.added && !intent.from ? raw("NULL::date") : sql`(${s.day})::date`} AS day, (${s.amount ?? raw("NULL")})::numeric AS amount, (${s.currency ?? lit(base)})::text AS currency,
    (${s.counts ?? raw("NULL")})::numeric AS counts, (${s.status ?? raw("NULL")})::text AS status, ${s.path} AS path, (${s.number ?? raw("NULL")})::int AS seq,
    ${named.length ? sql`coalesce(${join(named, " OR ")}, false)` : raw("false")} AS named, ${score} AS score
    FROM ${s.from} ${and.length ? sql`AND ${join(and, " AND ")}` : empty}`;
}

/** Who and what the books are about: ahead of the papers that mention them. */
const NAMES = new Set<Category>(["customers", "suppliers", "stock", "ledgers", "payroll"]);

type Row = Hit & { n: number; total: Prisma.Decimal | null; topic: boolean; best: number };

async function run(ctx: WorkspaceContext, intent: SearchIntent, today: string, employeeId: string | null, exact: string, only: Category | null, page: number, some: boolean): Promise<SearchGroup[]> {
  const parts = sources(ctx, intent, today, employeeId).flatMap((s) => answers(s, intent, ctx.user.id, ctx.workspace.defaultCurrency, exact, some) ?? []);
  if (!parts.length) return [];
  const from = (page - 1) * PAGE_SIZE;
  // One row of every category comes back whatever is open, so the tabs can show their counts.
  const wanted = only ? sql`rn = 1 OR (cat = ${only} AND rn > ${from} AND rn <= ${from + PAGE_SIZE})` : sql`rn <= ${PER_GROUP}`;
  const rows = await prisma.$queryRaw<(Row & { rn: number })[]>(sql`
    WITH hits AS (${join(parts, "\n UNION ALL ")}),
    ranked AS (SELECT hits.*, (count(*) OVER c)::int AS n, sum(counts) OVER c AS total, bool_or(named) OVER c AS topic, max(score) OVER c AS best,
        (row_number() OVER (PARTITION BY cat ORDER BY score DESC, day DESC NULLS LAST, seq DESC NULLS LAST, title, id))::int AS rn
      FROM hits WINDOW c AS (PARTITION BY cat))
    SELECT cat, what, id, title, sub, day, amount, currency, status, path, n, total, topic, best, rn FROM ranked WHERE ${wanted} ORDER BY cat, rn`);
  const groups = new Map<Category, SearchGroup & { rank: number }>();
  for (const { n, total, topic, best, rn, ...hit } of rows) {
    let g = groups.get(hit.cat);
    if (!g) groups.set(hit.cat, (g = { key: hit.cat, count: n, total, hits: [], rank: (topic ? 10 : 0) + best + (best > 1 && NAMES.has(hit.cat) ? 0.5 : 0) }));
    if (!only || (hit.cat === only && rn > from)) g.hits.push(hit);
  }
  // The kinds the question names first, then those with the closest names, then the usual order.
  return [...groups.values()].sort((a, b) => b.rank - a.rank || CATEGORY_KEYS.indexOf(a.key) - CATEGORY_KEYS.indexOf(b.key)).map(({ rank: _, ...g }) => g);
}

export type SearchResult = {
  intent: SearchIntent;
  groups: SearchGroup[];
  /** Set when nothing carried the dates asked for, so the groups are for any date. */
  widened: boolean;
  /** Set when nothing had every word, so the groups are what has some of them. */
  partial: boolean;
};

export async function searchWorkspace(ctx: WorkspaceContext, query: string, opts: { employeeId?: string | null; only?: Category | null; page?: number } = {}): Promise<SearchResult> {
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const intent = searchIntent(query, today, ctx.workspace.fyStartMonth);
  if (!intent.terms.length && !intent.from && !intent.bounds.length && !intent.mine) return { intent, groups: [], widened: false, partial: false };
  const exact = query.trim().toLowerCase();
  const go = (i: SearchIntent, some = false) => run(ctx, i, today, opts.employeeId ?? null, exact, opts.only ?? null, opts.page ?? 1, some);
  const groups = await go(intent);
  if (groups.length) return { intent, groups, widened: false, partial: false };

  // Nothing: rather than an empty page, the same for any date, then what has some of the words.
  const anyDate = { ...intent, from: undefined, to: undefined };
  const dated = Boolean(intent.from) && Boolean(intent.terms.length || intent.bounds.length || intent.mine);
  const several = intent.terms.length > 1;
  const [wider, looser] = await Promise.all([dated ? go(anyDate) : [], several ? go(intent, true) : []]);
  if (wider.length) return { intent, groups: wider, widened: true, partial: false };
  if (looser.length || !dated || !several) return { intent, groups: looser, widened: false, partial: looser.length > 0 };
  const last = await go(anyDate, true);
  return { intent, groups: last, widened: last.length > 0, partial: last.length > 0 };
}
