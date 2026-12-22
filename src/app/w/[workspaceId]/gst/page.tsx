import Link from "next/link";
import { AlertTriangle, Building2, Download, FileJson, FileSpreadsheet } from "lucide-react";
import { states } from "@/lib/accounting/gst-india";
import { gstr1Report, periodRange, registrations } from "@/lib/accounting/gst-register";
import { GSTR1_SECTIONS, gstr1Json, isAmendmentSection, sectionCsv, sectionTotals, type Gstr1Section } from "@/lib/accounting/gstr1";
import { Gstr1Filing } from "./gstr1-filing";
import { isService } from "@/lib/accounting/invoice-math";
import { dec } from "@/lib/money";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { addRegistration, classifyInvoice, setRegistrationScheme } from "./actions";
import { COMPOSITION_SCHEMES, isCompositionScheme, quarterOf } from "@/lib/accounting/composition";
import { Cmp08Card } from "./cmp08-card";
import { GstTabs } from "./tabs";

export const metadata = { title: "Indian GST exports" };

type Listed = { id: string; kind: string; invoice: string; description: string; amount: string; currency: string; reviewed: boolean; registration: string | null; partyGstin: string | null };

const STATE_OPTIONS = Object.entries(states).sort(([a], [b]) => a.localeCompare(b));
const inr = (v: string) => formatMoney(v, "INR", { decimals: true });

export default async function IndianGST({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ month?: string; registration?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "SETTINGS_MANAGE", "DATA_EXPORT"]);
  const query = await searchParams;
  const requested = query.month ?? "";
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : todayInTimeZone(ctx.workspace.timeZone).slice(0, 7);
  const { start, end } = periodRange(month);
  const monthLabel = start.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  const regs = await registrations(ws);
  const selected = regs.find((r) => r.id === query.registration) ?? regs[0] ?? null;
  // A composition registration files CMP-08 each quarter instead of GSTR-1 and GSTR-3B.
  const composition = selected && isCompositionScheme(selected.scheme) ? selected : null;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [documents, data] = await Promise.all([
    prisma.$queryRaw<Listed[]>`
      SELECT t.id,t."voucherType" AS kind,coalesce(t."invoiceNumber",t.number::text) AS invoice,t.description,t.amount::text AS amount,t.currency,
        (i."transactionId" IS NOT NULL) AS reviewed,coalesce(r.gstin,tr.gstin) AS registration,t."partyGstin" AS "partyGstin" FROM transactions t
      LEFT JOIN gst_b2b_invoices i ON i."transactionId"=t.id LEFT JOIN gst_registrations r ON r.id=i."registrationId"
      LEFT JOIN gst_registrations tr ON tr.id=t."gstRegistrationId"
      WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('SALES','CREDIT_NOTE')
      AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end} ORDER BY t.date,t.number`,
    selected && !composition ? gstr1Report(ws, selected.id, month) : null,
  ]);
  const manage = ctx.permissions.has("SETTINGS_MANAGE");
  const canExport = ctx.permissions.has("DATA_EXPORT");
  const status = (d: Listed) =>
    d.kind === "CREDIT_NOTE"
      ? d.registration
        ? { label: d.partyGstin ? "Credit note · B2B" : "Credit note · B2C", variant: "info" as const }
        : { label: "No GSTIN chosen", variant: "warning" as const }
      : d.reviewed
        ? { label: "B2B", variant: "success" as const }
        : d.registration && !d.partyGstin
          ? { label: "B2C", variant: "success" as const }
          : { label: "To review", variant: "warning" as const };
  const sales = documents.filter((d) => d.kind === "SALES");
  const waiting = documents.filter((d) => status(d).variant === "warning").length;
  const hsn = data ? [...data.report.hsnB2b.map((r) => ({ ...r, buyers: "B2B" })), ...data.report.hsnB2c.map((r) => ({ ...r, buyers: "B2C" }))] : [];
  const missingHsn = hsn.some((r) => !r.hsn);

  return (
    <>
      <PageHeader
        title="Indian GST exports"
        description="Prepare your monthly GSTR-1 and check GSTR-3B: review each sales invoice, then download the files for the GST Returns Offline Tool."
        actions={
          <form className="flex items-center gap-2">
            {selected && <input type="hidden" name="registration" value={selected.id} />}
            <Input type="month" name="month" defaultValue={month} required aria-label="Return month" className="w-44" />
            <Button variant="outline">View</Button>
          </form>
        }
      />

      <GstTabs workspaceId={ws} current="RETURNS" month={month} registration={selected?.id} />
      <div className={cn("grid items-start gap-6", manage && "lg:grid-cols-3")}>
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Your GST registrations</CardTitle>
              <CardDescription>One for each GSTIN your business holds. Returns are prepared per registration.</CardDescription>
            </CardHeader>
            {regs.length ? (
              <ul className="divide-y divide-border/60 border-t border-border/60">
                {regs.map((r) => (
                  <li key={r.id} className={cn("flex flex-wrap items-center justify-between gap-3 px-5 py-4", r.id === selected?.id && regs.length > 1 && "bg-muted/40")}>
                    <div className="min-w-0">
                      <p className="font-medium">{r.legalName}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        <span className="font-mono">{r.gstin}</span> · {states[r.gstin.slice(0, 2)]} · {r.constitution}
                      </p>
                      {isCompositionScheme(r.scheme) && (
                        <Badge variant="muted" className="mt-1">
                          Composition · {COMPOSITION_SCHEMES[r.scheme].label}, {Number(r.compositionRate ?? COMPOSITION_SCHEMES[r.scheme].rate)}%
                        </Badge>
                      )}
                    </div>
                    {regs.length > 1 &&
                      (r.id === selected?.id ? (
                        <Badge variant="info">Showing</Badge>
                      ) : (
                        <Button asChild size="sm" variant="outline">
                          <Link href={`?${new URLSearchParams({ month, registration: r.id })}`}>Show returns</Link>
                        </Button>
                      ))}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={Building2} title="No GST registration yet" description={manage ? "Add your business's GSTIN to start preparing returns." : "Ask an administrator to add your business's GSTIN."} />
            )}
          </Card>

          {composition && (
            <Cmp08Card ws={ws} registration={composition} quarter={quarterOf(month + "-01")} today={today} canBook={ctx.permissions.has("TRANSACTION_CREATE")} />
          )}

          {data && (
            <Card className="overflow-hidden">
              <CardHeader className="sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <CardTitle>GSTR-1 for {monthLabel}</CardTitle>
                  <CardDescription>
                    One CSV per table for {data.registration.gstin}, for the Offline Tool. Or the whole return as one JSON file for the portal (GSTR-1 › Prepare Offline › Upload): try it on one month first, and check the summary on the portal before you file.
                  </CardDescription>
                </div>
                {canExport && (() => {
                  let problem: string | null = null;
                  try {
                    gstr1Json(data.report, data.registration.gstin, month);
                  } catch (e) {
                    problem = e instanceof Error ? e.message : "Fix the tables below first.";
                  }
                  return problem ? (
                    <span className="max-w-56 self-start text-xs text-warning">Portal JSON: {problem}</span>
                  ) : (
                    <Button asChild size="sm" variant="outline" className="self-start">
                      <a href={`/api/w/${ws}/gst/gstr1?${new URLSearchParams({ month, registration: data.registration.id, section: "json" })}`}>
                        <FileJson /> Portal JSON
                      </a>
                    </Button>
                  );
                })()}
              </CardHeader>
              {data.report.unreviewed.length > 0 && (
                <div className="px-6 pb-4">
                  <Alert variant="warning">
                    {data.report.unreviewed.length === 1 ? "An invoice" : `${data.report.unreviewed.length} invoices`} to registered customers {data.report.unreviewed.length === 1 ? "isn't" : "aren't"} in the B2B
                    file yet ({data.report.unreviewed.map((d) => d.number).join(", ")}). Review {data.report.unreviewed.length === 1 ? "it" : "them"} to include {data.report.unreviewed.length === 1 ? "it" : "them"}.
                  </Alert>
                </div>
              )}
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Table</TH>
                    <TH className="text-right">Entries</TH>
                    <TH className="text-right">Taxable value</TH>
                    <TH className="text-right">Tax</TH>
                    <TH className="pr-6 text-right">File</TH>
                  </TR>
                </THead>
                <TBody>
                  {(Object.keys(GSTR1_SECTIONS) as Gstr1Section[]).map((key) => {
                    const s = GSTR1_SECTIONS[key];
                    const totals = sectionTotals(data.report, key);
                    if (isAmendmentSection(key) && !totals.count) return null;
                    let problem: string | null = null;
                    if (totals.count) {
                      try {
                        sectionCsv(data.report, key);
                      } catch (e) {
                        problem = e instanceof Error ? e.message : "Check the documents in this table.";
                      }
                    }
                    return (
                      <TR key={key}>
                        <TD className="pl-6">
                          <p className="font-medium">
                            <span className="mr-1.5 text-xs font-normal text-muted-foreground tabular">{s.table}</span>
                            {s.title}
                          </p>
                          <p className="text-xs text-muted-foreground">{s.detail}</p>
                          {problem && (
                            <p className="mt-1 flex items-start gap-1 text-xs text-warning">
                              <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden /> {problem}
                            </p>
                          )}
                        </TD>
                        <TD className="text-right tabular">{totals.count || "—"}</TD>
                        <TD className="whitespace-nowrap text-right tabular">{totals.count && totals.taxable !== null ? inr(totals.taxable) : "—"}</TD>
                        <TD className="whitespace-nowrap text-right tabular">{totals.count && totals.tax !== null ? inr(totals.tax) : "—"}</TD>
                        <TD className="pr-6 text-right">
                          {totals.count > 0 && !problem && canExport ? (
                            <Button asChild size="sm" variant="ghost" aria-label={`Download ${s.title}`}>
                              <a href={`/api/w/${ws}/gst/gstr1?${new URLSearchParams({ month, registration: data.registration.id, section: key })}`}>
                                <Download /> CSV
                              </a>
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">{totals.count ? (problem ? "Fix first" : "") : "None"}</span>
                          )}
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
              <Gstr1Filing ws={ws} registration={data.registration.id} month={month} today={today} filing={data.filing} amend={data.report.amend} canManage={manage} />
            </Card>
          )}

          {data && (
            <Card className="overflow-hidden">
              <CardHeader>
                <CardTitle>GSTR-3B summary for {monthLabel}</CardTitle>
                <CardDescription>
                  Tax on this month&apos;s sales less credit notes, against the input tax on supplier bills less debit notes made under this GSTIN
                  {data.gstr3b.purchaseDocuments ? ` (${data.gstr3b.purchaseDocuments} this month)` : " (none this month)"}. An estimate from your books: match the credit with GSTR-2B before you file.
                </CardDescription>
              </CardHeader>
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Tax</TH>
                    <TH className="text-right">On sales (3.1)</TH>
                    {data.gstr3b.reverseCharge.documents > 0 && <TH className="text-right">Reverse charge (3.1(d))</TH>}
                    <TH className="text-right">Input credit (4A)</TH>
                    <TH className="pr-6 text-right">Difference</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.gstr3b.heads.map((h) => (
                    <TR key={h.head}>
                      <TD className="pl-6 font-medium uppercase">{h.head}</TD>
                      <TD className="whitespace-nowrap text-right tabular">{inr(h.output)}</TD>
                      {data.gstr3b.reverseCharge.documents > 0 && <TD className="whitespace-nowrap text-right tabular">{inr(h.rcm)}</TD>}
                      <TD className="whitespace-nowrap text-right tabular">{inr(h.credit)}</TD>
                      <TD className={cn("whitespace-nowrap pr-6 text-right font-medium tabular", dec(h.net).lt(0) && "text-income")}>
                        {dec(h.net).lt(0) ? `${inr(dec(h.net).neg().toString())} credit left` : `${inr(h.net)} to pay`}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <CardContent className="flex flex-wrap gap-x-6 gap-y-1 pt-4 text-sm text-muted-foreground">
                <span>
                  Taxable sales: <span className="font-medium text-foreground tabular">{inr(data.gstr3b.taxable)}</span>
                </span>
                <span>
                  Nil-rated or exempt sales: <span className="font-medium text-foreground tabular">{inr(data.gstr3b.nil)}</span>
                </span>
                {dec(data.gstr3b.zeroRated.taxable).gt(0) && (
                  <span>
                    Exports (3.1(b), zero-rated): <span className="font-medium text-foreground tabular">{inr(data.gstr3b.zeroRated.taxable)}</span>
                    {dec(data.gstr3b.zeroRated.igst).gt(0) && <>, IGST <span className="font-medium text-foreground tabular">{inr(data.gstr3b.zeroRated.igst)}</span> (in the IGST on sales above)</>}
                  </span>
                )}
                {data.gstr3b.reverseCharge.documents > 0 && (
                  <span>
                    Reverse charge on {data.gstr3b.reverseCharge.documents} {data.gstr3b.reverseCharge.documents === 1 ? "supplier document" : "supplier bills and notes"} (value{" "}
                    <span className="font-medium text-foreground tabular">{inr(data.gstr3b.reverseCharge.taxable)}</span>): pay{" "}
                    <span className="font-medium text-foreground tabular">{inr(data.gstr3b.reverseCharge.cash)}</span> in cash. Input credit includes the same amount (4A(3)).
                  </span>
                )}
                <span>The portal sets IGST credit off first; the difference here is before that.</span>
              </CardContent>
            </Card>
          )}

          <Card className="overflow-hidden">
            <CardHeader className="sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <CardTitle>Sales and credit notes for {monthLabel}</CardTitle>
                <CardDescription>Invoices made with your GSTIN chosen are sorted automatically. Review older ones to add them.</CardDescription>
              </div>
              {documents.length > 0 && (
                <Badge variant={waiting ? "warning" : "success"} className="self-start">
                  {waiting ? `${waiting} to review` : "All sorted"}
                </Badge>
              )}
            </CardHeader>
            {documents.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Number</TH>
                    <TH>Details</TH>
                    <TH className="text-right">Amount</TH>
                    <TH className="pr-6">GSTR-1</TH>
                  </TR>
                </THead>
                <TBody>
                  {documents.map((d) => {
                    const s = status(d);
                    return (
                      <TR key={d.id}>
                        <TD className="whitespace-nowrap pl-6 font-medium">
                          <Link href={`/w/${ws}/transactions/${d.id}`} className="hover:underline">
                            {d.invoice}
                          </Link>
                        </TD>
                        <TD className="text-muted-foreground">
                          {d.description}
                          {d.registration && regs.length > 1 && <span className="block font-mono text-xs">{d.registration}</span>}
                        </TD>
                        <TD className="whitespace-nowrap text-right tabular">{(d.kind === "CREDIT_NOTE" ? "− " : "") + formatMoney(d.amount, d.currency)}</TD>
                        <TD className="pr-6">
                          <Badge variant={s.variant}>{s.label}</Badge>
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            ) : (
              <EmptyState icon={FileSpreadsheet} title={`No sales in ${monthLabel}`} description="Invoices and credit notes you post in Invoices and bills appear here." />
            )}
          </Card>

          {data && (
            <Card className="overflow-hidden">
              <CardHeader>
                <CardTitle>HSN summary for {monthLabel}</CardTitle>
                <CardDescription>GSTR-1 table 12: items sold, less credit notes, by HSN or SAC code, unit and GST rate.</CardDescription>
              </CardHeader>
              {hsn.length ? (
                <>
                  {missingHsn && (
                    <div className="px-6 pb-4">
                      <Alert variant="warning">Some items have no HSN or SAC code. Add the code on future invoices; the HSN files need every line to have one.</Alert>
                    </div>
                  )}
                  <Table>
                    <THead>
                      <TR>
                        <TH className="pl-6">HSN/SAC</TH>
                        <TH>Description</TH>
                        <TH>Buyers</TH>
                        <TH className="text-right">Quantity</TH>
                        <TH className="text-right">Rate</TH>
                        <TH className="text-right">Taxable value</TH>
                        <TH className="pr-6 text-right">Tax</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {hsn.map((r) => (
                        <TR key={`${r.buyers}-${r.hsn}-${r.unit}-${r.rate}`}>
                          <TD className="pl-6 font-mono text-xs">{r.hsn || <Badge variant="warning">Missing</Badge>}</TD>
                          <TD className="text-muted-foreground">{r.description}</TD>
                          <TD className="text-xs text-muted-foreground">{r.buyers}</TD>
                          <TD className="whitespace-nowrap text-right tabular">{isService(r.hsn) ? "—" : `${Number(r.qty)} ${r.unit}`}</TD>
                          <TD className="text-right tabular">{Number(r.rate)}%</TD>
                          <TD className="whitespace-nowrap text-right tabular">{inr(r.taxable)}</TD>
                          <TD className="whitespace-nowrap pr-6 text-right tabular">{inr(dec(r.igst).plus(r.cgst).plus(r.sgst).toString())}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </>
              ) : (
                <EmptyState icon={FileSpreadsheet} title="No items yet" description="Sales invoices with item lines, posted this month under this GSTIN, are summarised here." />
              )}
            </Card>
          )}

          <Alert title="What this covers">
            B2B with SEZ supplies (6B) and deemed exports (6C), B2C large and small, exports (6A), credit notes, nil-rated sales, the HSN summary and documents issued. Zero-rated items are listed as nil-rated: move any exempt or non-GST amounts in the Offline Tool.
            Amendments to filed months aren&apos;t prepared here. Check an export&apos;s shipping bill and port code on the portal before you file.
          </Alert>
        </div>

        {manage && (
          <div className="min-w-0 space-y-6">
            {regs.length > 0 && sales.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Review an invoice</CardTitle>
                  <CardDescription>For invoices made without your GSTIN chosen: say which GSTIN it was under and who it was for.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ActionForm action={classifyInvoice.bind(null, ws, month)} className="grid gap-4">
                    <FormField label="Invoice" htmlFor="g-invoice" required>
                      <NativeSelect id="g-invoice" name="invoice" required>
                        {[...sales]
                          .sort((a, b) => Number(status(a).variant !== "warning") - Number(status(b).variant !== "warning"))
                          .map((i) => (
                            <option key={i.id} value={i.id}>
                              {i.invoice} · {i.description}
                              {status(i).variant === "warning" ? "" : ` (${status(i).label})`}
                            </option>
                          ))}
                      </NativeSelect>
                    </FormField>
                    <FormField label="Your registration" htmlFor="g-registration" required>
                      <NativeSelect id="g-registration" name="registration" required defaultValue={selected?.id}>
                        {regs.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.legalName} · {r.gstin}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <FormField label="Customer GSTIN" htmlFor="g-recipient" hint="Leave blank for an unregistered customer (B2C).">
                      <Input id="g-recipient" name="recipient" maxLength={15} placeholder="15 characters" className="font-mono uppercase placeholder:font-sans placeholder:normal-case" />
                    </FormField>
                    <FormField label="Customer legal name" htmlFor="g-name" hint="Needed when there's a GSTIN.">
                      <Input id="g-name" name="name" maxLength={160} />
                    </FormField>
                    <FormField label="Place of supply" htmlFor="g-place" required>
                      <NativeSelect id="g-place" name="place" required defaultValue="">
                        <option value="">Choose a state or territory…</option>
                        {STATE_OPTIONS.map(([code, state]) => (
                          <option key={code} value={code}>
                            {code} · {state}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/70 bg-muted/30 p-3 text-xs text-muted-foreground">
                      <input type="checkbox" name="confirmed" required className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand-from)]" />
                      <span>I confirm this is a regular domestic sale with no reverse charge, cess, e-commerce operator, differential rate, SEZ, export or deemed export treatment.</span>
                    </label>
                    <SubmitButton>Mark as reviewed</SubmitButton>
                  </ActionForm>
                </CardContent>
              </Card>
            )}

            {regs.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Composition scheme</CardTitle>
                  <CardDescription>A registration under the composition scheme issues bills of supply, pays a flat rate on turnover each quarter (CMP-08) and claims no input credit.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ActionForm action={setRegistrationScheme.bind(null, ws)} className="grid gap-4">
                    <FormField label="Registration" htmlFor="s-registration" required>
                      <NativeSelect id="s-registration" name="registration" required defaultValue={selected?.id}>
                        {regs.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.gstin} · {isCompositionScheme(r.scheme) ? COMPOSITION_SCHEMES[r.scheme].label : "Regular"}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <FormField label="Scheme" htmlFor="s-scheme" required>
                      <NativeSelect id="s-scheme" name="scheme" required defaultValue={selected?.scheme ?? "REGULAR"}>
                        <SchemeOptions />
                      </NativeSelect>
                    </FormField>
                    <FormField label="Rate on turnover (%)" htmlFor="s-rate" hint="Leave blank for the scheme's rate.">
                      <Input id="s-rate" name="compositionRate" type="number" step=".01" min=".01" max="99.99" inputMode="decimal" className="tabular" />
                    </FormField>
                    <SubmitButton variant="outline">Save scheme</SubmitButton>
                  </ActionForm>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle>Add a GST registration</CardTitle>
              </CardHeader>
              <CardContent>
                <ActionForm action={addRegistration.bind(null, ws)} className="grid gap-4">
                  <FormField label="GSTIN" htmlFor="g-gstin" required>
                    <Input id="g-gstin" name="gstin" maxLength={15} placeholder="15 characters" className="font-mono uppercase placeholder:font-sans placeholder:normal-case" required />
                  </FormField>
                  <FormField label="Registered legal name" htmlFor="g-legal" required>
                    <Input id="g-legal" name="legalName" maxLength={160} required />
                  </FormField>
                  <FormField label="Constitution of business" htmlFor="g-constitution" required hint="As on the registration certificate.">
                    <Input id="g-constitution" name="constitution" maxLength={120} placeholder="e.g. LLP, partnership, private limited" required />
                  </FormField>
                  <FormField label="Scheme" htmlFor="g-scheme">
                    <NativeSelect id="g-scheme" name="scheme" defaultValue="REGULAR">
                      <SchemeOptions />
                    </NativeSelect>
                  </FormField>
                  <SubmitButton variant={regs.length ? "outline" : "default"}>Add registration</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}

function SchemeOptions() {
  return (
    <>
      <option value="REGULAR">Regular (GSTR-1 and GSTR-3B)</option>
      {Object.entries(COMPOSITION_SCHEMES).map(([key, s]) => (
        <option key={key} value={key}>
          Composition: {s.label}, {s.rate}%
        </option>
      ))}
    </>
  );
}
