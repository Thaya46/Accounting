import Link from "next/link";
import { FileUp, Inbox } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { registrations } from "@/lib/accounting/gst-register";
import { gstr2bView } from "@/lib/accounting/gstr2b";
import { rowTax, type MatchResult, type MatchState } from "@/lib/accounting/gstr2b-match";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { import2bAction, link2bAction } from "../e-actions";
import { GstPeriod, GstTabs } from "../tabs";

export const metadata = { title: "GSTR-2B matching" };

const STATE: Record<MatchState, { label: string; variant: "success" | "warning" | "info" | "danger" }> = {
  matched: { label: "Matched", variant: "success" },
  differs: { label: "Amounts differ", variant: "warning" },
  probable: { label: "Probable match", variant: "info" },
  missing: { label: "Not in your books", variant: "danger" },
};
const ORDER: MatchState[] = ["differs", "probable", "missing", "matched"];
const SHOW = { attention: "Needs a look", matched: "Matched", all: "All" } as const;
type Show = keyof typeof SHOW;
const SECTION_LABEL: Record<string, string> = { B2B: "Invoice", B2BA: "Amended invoice", CDNR: "Note", CDNRA: "Amended note", IMPG: "Bill of entry (import)", IMPGSZ: "Bill of entry (from an SEZ)" };

export default async function Gstr2b({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ month?: string; registration?: string; show?: string; imported?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "TRANSACTION_VIEW"]);
  const sp = await searchParams;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? "") ? sp.month! : previousMonth(today);
  const regs = await registrations(ws);
  const selected = regs.find((r) => r.id === sp.registration) ?? regs[0] ?? null;
  const canImport = ["DATA_IMPORT", "SETTINGS_MANAGE", "TRANSACTION_CREATE"].some((p) => ctx.permissions.has(p as never));
  const monthLabel = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const money = (v: string) => formatMoney(v, "INR", { decimals: true });

  const header = (
    <>
      <PageHeader
        title="GSTR-2B matching"
        description="Check the input tax credit your suppliers reported against the bills in your books, before you claim it in GSTR-3B."
        actions={<GstPeriod month={month} registrations={regs} selected={selected?.id ?? null} />}
      />
      <GstTabs workspaceId={ws} current="2B" month={month} registration={selected?.id} />
    </>
  );
  if (!selected) {
    return (
      <>
        {header}
        <Card>
          <EmptyState icon={Inbox} title="Add your GST registration first" description="GSTR-2B is matched per GSTIN. Add yours on the GSTR-1 and 3B page." />
        </Card>
      </>
    );
  }

  const view = await gstr2bView(ws, selected.id, month);
  const attention = view.results.filter((r) => r.state !== "matched").length;
  const show: Show = sp.show === "matched" || sp.show === "all" || sp.show === "attention" ? sp.show : attention ? "attention" : "all";
  const listed = view.results
    .filter((r) => (show === "all" ? true : show === "matched" ? r.state === "matched" : r.state !== "matched"))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const billsOf = (gstin: string) => view.unmatchedBills.filter((b) => b.supplierGstin === gstin);
  const showHref = (s: Show) => `?${new URLSearchParams({ month, registration: selected.id, show: s })}`;

  return (
    <>
      {header}
      {sp.imported === "1" && view.imported && (
        <Alert variant="success" className="mb-6">
          GSTR-2B for {monthLabel} imported: {view.imported.rows} {view.imported.rows === 1 ? "document" : "documents"}, {view.summary.counts.matched} matched with your bills.
        </Alert>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Credit in GSTR-2B" value={money(view.summary.itcIn2b)} note={view.imported ? `${view.results.length} documents for ${monthLabel}` : `Import ${monthLabel}'s file`} />
        <Tile label="Matched with your bills" value={money(view.summary.itcMatched)} note={`${view.summary.counts.matched} matched`} />
        <Tile
          label="Not in your books"
          value={money(view.summary.itcNotBooked)}
          note={view.summary.counts.missing ? `${view.summary.counts.missing} to enter or match` : "Nothing missing"}
          tone={view.summary.counts.missing ? "warning" : undefined}
        />
        <Tile label="Waiting for suppliers" value={money(view.summary.itcWaiting)} note={`${view.notIn2b.length} ${view.notIn2b.length === 1 ? "bill" : "bills"} this year not in any 2B`} />
      </div>

      <div className={cn("grid items-start gap-6", canImport && "lg:grid-cols-3")}>
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Supplier documents in GSTR-2B</CardTitle>
              <CardDescription>
                {view.imported
                  ? `${view.imported.fileName}, imported ${formatDate(view.imported.createdAt)} by ${view.imported.by}${view.imported.generatedOn ? `. The portal made it on ${formatDate(view.imported.generatedOn)}` : ""}.`
                  : `No GSTR-2B imported for ${selected.gstin} for ${monthLabel} yet.`}
              </CardDescription>
            </CardHeader>
            {view.imported && view.results.length > 0 && (
              <div className="flex flex-wrap gap-2 px-6 pb-4">
                {(Object.keys(SHOW) as Show[]).map((s) => (
                  <Link
                    key={s}
                    href={showHref(s)}
                    aria-current={s === show ? "true" : undefined}
                    className={cn("rounded-full border px-3 py-1 text-xs font-medium", s === show ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted")}
                  >
                    {SHOW[s]} ({s === "all" ? view.results.length : s === "matched" ? view.summary.counts.matched : attention})
                  </Link>
                ))}
              </div>
            )}
            {view.summary.blocked > 0 && (
              <div className="px-6 pb-4">
                <Alert variant="warning">
                  {view.summary.blocked} {view.summary.blocked === 1 ? "document is" : "documents are"} marked &quot;ITC not available&quot; by the portal: don&apos;t claim that credit.
                </Alert>
              </div>
            )}
            {listed.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Supplier</TH>
                    <TH>Document</TH>
                    <TH className="text-right">Taxable</TH>
                    <TH className="text-right">Tax</TH>
                    <TH>In your books</TH>
                    <TH className="pr-6">Status</TH>
                  </TR>
                </THead>
                <TBody>
                  {listed.map((r) => (
                    <Row key={r.row.id} r={r} ws={ws} money={money} canMatch={canImport} bills={billsOf(r.row.supplierGstin)} />
                  ))}
                </TBody>
              </Table>
            ) : (
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  {view.imported ? (view.results.length ? "Nothing here." : "Your suppliers reported nothing for this month.") : "Import the file to see what your suppliers reported."}
                </p>
              </CardContent>
            )}
          </Card>

          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Bills not in any GSTR-2B yet</CardTitle>
              <CardDescription>Bills with GST from this financial year that no imported GSTR-2B lists. Credit on them can be claimed once the supplier files.</CardDescription>
            </CardHeader>
            {view.notIn2b.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Supplier</TH>
                    <TH>Bill</TH>
                    <TH className="text-right">Taxable</TH>
                    <TH className="pr-6 text-right">Tax</TH>
                  </TR>
                </THead>
                <TBody>
                  {view.notIn2b.map((b) => (
                    <TR key={b.id}>
                      <TD className="pl-6">
                        <p className="font-medium">{b.supplierName}</p>
                        <p className="font-mono text-xs text-muted-foreground">{b.supplierGstin}</p>
                      </TD>
                      <TD>
                        <Link href={`/w/${ws}/transactions/${b.id}`} className="font-medium text-primary hover:underline">
                          {b.number}
                        </Link>
                        <p className="text-xs text-muted-foreground">{formatDate(b.date)}</p>
                      </TD>
                      <TD className="text-right tabular">{money(b.taxable)}</TD>
                      <TD className="pr-6 text-right tabular">{money(b.tax)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <CardContent>
                <p className="text-sm text-muted-foreground">Every bill with GST this year is in an imported GSTR-2B.</p>
              </CardContent>
            )}
          </Card>
        </div>

        {canImport && (
          <Card>
            <CardHeader>
              <CardTitle>Import GSTR-2B</CardTitle>
              <CardDescription>On the GST portal: Returns → GSTR-2B → choose the month → Download JSON. Importing a month again replaces it and keeps your matches.</CardDescription>
            </CardHeader>
            <CardContent>
              <ActionForm action={import2bAction.bind(null, ws)} className="space-y-4">
                <input type="hidden" name="registration" value={selected.id} />
                <input type="hidden" name="month" value={month} />
                <label className="block space-y-1.5 text-sm font-medium">
                  <span>GSTR-2B file for {selected.gstin}</span>
                  <input
                    type="file"
                    name="file"
                    accept=".json,application/json"
                    required
                    className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-muted"
                  />
                </label>
                <p className="text-xs text-muted-foreground">If you got a ZIP, unzip it and choose the JSON inside. The file says which month it is for.</p>
                <SubmitButton>
                  <FileUp /> Import
                </SubmitButton>
              </ActionForm>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}

function Row({ r, ws, money, canMatch, bills }: { r: MatchResult; ws: string; money: (v: string) => string; canMatch: boolean; bills: { id: string; number: string; date: string; taxable: string }[] }) {
  const s = STATE[r.state];
  const note = r.row.section.startsWith("CDN");
  const sign = note && r.row.noteType === "C" ? "−" : "";
  return (
    <TR className="align-top">
      <TD className="pl-6">
        <p className="font-medium">{r.row.supplierName}</p>
        <p className="font-mono text-xs text-muted-foreground">{r.row.supplierGstin}</p>
      </TD>
      <TD>
        <p className="font-medium">{r.row.number}</p>
        <p className="text-xs text-muted-foreground">
          {note ? (r.row.noteType === "C" ? "Credit note" : "Debit note") : SECTION_LABEL[r.row.section]} · {formatDate(r.row.date)}
        </p>
        {(r.row.reverseCharge || !r.row.itcAvailable) && (
          <p className="text-xs font-medium text-warning">{[r.row.reverseCharge && "Reverse charge", !r.row.itcAvailable && "ITC not available"].filter(Boolean).join(" · ")}</p>
        )}
      </TD>
      <TD className="text-right tabular">
        {sign}
        {money(r.row.taxable)}
      </TD>
      <TD className="text-right tabular">
        {sign}
        {money(rowTax(r.row).toFixed(2))}
      </TD>
      <TD>
        {r.book ? (
          <div className="space-y-0.5">
            <Link href={`/w/${ws}/transactions/${r.book.id}`} className="font-medium text-primary hover:underline">
              {r.book.number}
            </Link>
            <p className="text-xs text-muted-foreground">
              {formatDate(r.book.date)} · {money(r.book.taxable)}
            </p>
            {r.state === "differs" && (
              <p className="text-xs font-medium text-warning">
                {[r.taxableDiff !== "0.00" && `Taxable off by ${money(r.taxableDiff)}`, r.taxDiff !== "0.00" && `tax off by ${money(r.taxDiff)}`].filter(Boolean).join(", ")}
              </p>
            )}
            {canMatch && (r.state === "probable" || r.row.linkedTransactionId) && (
              <ActionForm action={link2bAction.bind(null, ws)} className="flex flex-wrap gap-2 pt-1">
                <input type="hidden" name="row" value={r.row.id} />
                <input type="hidden" name="bill" value={r.row.linkedTransactionId ? "" : r.book.id} />
                <SubmitButton size="sm" variant="outline">
                  {r.row.linkedTransactionId ? "Clear match" : "Confirm match"}
                </SubmitButton>
              </ActionForm>
            )}
          </div>
        ) : canMatch && bills.length ? (
          <ActionForm action={link2bAction.bind(null, ws)} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="row" value={r.row.id} />
            <select name="bill" required aria-label="Bill to match" className="h-8 max-w-48 rounded-lg border border-input bg-card px-2 text-xs">
              <option value="">Match to a bill…</option>
              {bills.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.number} · {formatDate(b.date)} · {money(b.taxable)}
                </option>
              ))}
            </select>
            <SubmitButton size="sm" variant="outline">
              Match
            </SubmitButton>
          </ActionForm>
        ) : (
          <p className="text-xs text-muted-foreground">{note ? "No matching debit note" : "Enter this bill if you received the goods or services"}</p>
        )}
      </TD>
      <TD className="pr-6">
        <Badge variant={s.variant}>{s.label}</Badge>
      </TD>
    </TR>
  );
}

function previousMonth(today: string) {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "warning" }) {
  return (
    <Card>
      <CardContent className="space-y-1 pt-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="text-xl font-semibold tracking-tight tabular">{value}</p>
        {note && <p className={tone === "warning" ? "text-xs font-medium text-warning" : "text-xs text-muted-foreground"}>{note}</p>}
      </CardContent>
    </Card>
  );
}
