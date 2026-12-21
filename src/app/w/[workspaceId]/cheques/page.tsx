import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, Banknote, Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { chequeOptions, chequeRegister, STATUS_LABEL, type Direction } from "@/lib/accounting/cheques";
import { cn } from "@/lib/utils";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ChequeTabs, STATUS_BADGE } from "./tabs";
import { ChequeActions } from "./cheque-actions";

export const metadata = { title: "Cheques" };

const STATUSES = ["OPEN", "PDC", "IN_HAND", "DEPOSITED", "ISSUED", "CLEARED", "BOUNCED", "CANCELLED", "ALL"] as const;

export default async function Cheques({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ dir?: string; status?: string; bank?: string; saved?: string }> }) {
  const { workspaceId: ws } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const direction: Direction | null = sp.dir === "ISSUED" || sp.dir === "RECEIVED" ? sp.dir : null;
  const status = STATUSES.includes(sp.status as (typeof STATUSES)[number]) ? sp.status! : "OPEN";
  const [reg, options] = await Promise.all([chequeRegister(ctx, { direction, status: status === "ALL" ? null : status, bank: sp.bank || null }), chequeOptions(ws)]);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const href = (over: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const all = { dir: direction, status, bank: sp.bank ?? null, ...over };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, v);
    return `/w/${ws}/cheques?${q}`;
  };
  const tiles = [
    { label: "Received, post-dated", v: reg.summary.receivedPdc, link: href({ dir: "RECEIVED", status: "PDC" }) },
    { label: "Received, not yet cleared", v: reg.summary.inHand, link: href({ dir: "RECEIVED", status: "OPEN" }) },
    { label: "Issued, post-dated", v: reg.summary.issuedPdc, link: href({ dir: "ISSUED", status: "PDC" }) },
    { label: "Issued, not yet cleared", v: reg.summary.issuedOpen, link: href({ dir: "ISSUED", status: "ISSUED" }) },
  ];
  const due = reg.cheques.filter((c) => c.dueToBook);

  return (
    <>
      <PageHeader
        title="Cheques"
        description="Cheques you issue and receive: post-dated cheques wait here until their date, then become payments or receipts. Bounced and cancelled cheques reverse their entry."
        actions={
          canCreate && options.banks.length ? (
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm">
                <Link href={`/w/${ws}/cheques/new?dir=RECEIVED`}>
                  <ArrowDownLeft /> Cheque received
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href={`/w/${ws}/cheques/new?dir=ISSUED`}>
                  <ArrowUpRight /> Cheque issued
                </Link>
              </Button>
            </div>
          ) : undefined
        }
      />
      <ChequeTabs workspaceId={ws} current="REGISTER" />
      {sp.saved && (
        <Alert variant="success" className="mb-4">
          {sp.saved}
        </Alert>
      )}
      {!options.banks.length && (
        <Alert variant="info" className="mb-4">
          Add a bank account in the chart of accounts to record cheques.
        </Alert>
      )}
      {due.length > 0 && (
        <Alert variant="warning" title={`${due.length} post-dated ${due.length === 1 ? "cheque is" : "cheques are"} due`} className="mb-4">
          Their date has come. Choose <strong>Book</strong> to put each one in the books.
        </Alert>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <Link key={t.label} href={t.link} className="rounded-2xl border bg-card p-4 shadow-xs transition-colors hover:border-primary/40">
            <p className="text-xs text-muted-foreground">{t.label}</p>
            <p className="mt-1 text-lg font-semibold tabular">{money(t.v.amount)}</p>
            <p className="text-xs text-muted-foreground">
              {t.v.count} {t.v.count === 1 ? "cheque" : "cheques"}
            </p>
          </Link>
        ))}
      </div>

      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="gap-3">
          <div>
            <CardTitle>Cheque register</CardTitle>
            <CardDescription>The latest 300 matching cheques.</CardDescription>
          </div>
          <form className="flex flex-wrap items-center gap-2" action={`/w/${ws}/cheques`}>
            <div className="flex gap-1" role="group" aria-label="Direction">
              {([null, "RECEIVED", "ISSUED"] as const).map((d) => (
                <Link key={d ?? "all"} href={href({ dir: d })} aria-current={direction === d ? "true" : undefined} className={cn("rounded-full border px-3 py-1 text-sm", direction === d ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted")}>
                  {d === null ? "All" : d === "RECEIVED" ? "Received" : "Issued"}
                </Link>
              ))}
            </div>
            {direction && <input type="hidden" name="dir" value={direction} />}
            <NativeSelect name="status" defaultValue={status} aria-label="Status" className="h-8 w-auto text-sm">
              <option value="OPEN">Not yet cleared</option>
              {STATUSES.filter((s) => s !== "OPEN" && s !== "ALL").map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s as keyof typeof STATUS_LABEL]}
                </option>
              ))}
              <option value="ALL">All</option>
            </NativeSelect>
            {options.banks.length > 1 && (
              <NativeSelect name="bank" defaultValue={sp.bank ?? ""} aria-label="Bank" className="h-8 w-auto text-sm">
                <option value="">All banks</option>
                {options.banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            )}
            <Button type="submit" size="sm" variant="outline">
              Show
            </Button>
          </form>
        </CardHeader>
        {reg.cheques.length ? (
          <div className="overflow-x-auto">
            <Table className="min-w-[860px]">
              <THead>
                <TR>
                  <TH className="pl-6">Cheque</TH>
                  <TH>{direction === "ISSUED" ? "Paid to" : direction === "RECEIVED" ? "Received from" : "Party"}</TH>
                  <TH>Bank</TH>
                  <TH className="text-right">Amount</TH>
                  <TH>Status</TH>
                  <TH>Entry</TH>
                  <TH className="pr-6 text-right">
                    <span className="sr-only">Actions</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {reg.cheques.map((c) => (
                  <TR key={c.id}>
                    <TD className="pl-6">
                      <span className="flex items-center gap-1.5 font-mono font-medium">
                        {c.direction === "RECEIVED" ? <ArrowDownLeft className="h-3.5 w-3.5 text-income" aria-label="Received" /> : <ArrowUpRight className="h-3.5 w-3.5 text-expense" aria-label="Issued" />}
                        {c.number}
                      </span>
                      <span className="block text-xs text-muted-foreground">Dated {formatDate(c.chequeDate)}</span>
                    </TD>
                    <TD>
                      {c.party.name}
                      {(c.billRef || c.drawnOn) && <span className="block text-xs text-muted-foreground">{[c.billRef ? `For ${c.billRef}` : "", c.drawnOn ? `On ${c.drawnOn}` : ""].filter(Boolean).join(" · ")}</span>}
                    </TD>
                    <TD className="text-sm">{c.bank.name}</TD>
                    <TD className="text-right font-medium tabular">{money(c.amount)}</TD>
                    <TD>
                      <Badge variant={STATUS_BADGE[c.status]}>{c.dueToBook ? "Due to book" : STATUS_LABEL[c.status]}</Badge>
                      <span className="block text-xs text-muted-foreground">
                        {c.status === "CLEARED" && c.clearedOn
                          ? formatDate(c.clearedOn)
                          : c.status === "BOUNCED" && c.bouncedOn
                            ? `${formatDate(c.bouncedOn)}${c.reason ? ` · ${c.reason}` : ""}`
                            : c.status === "CANCELLED" && c.cancelledOn
                              ? `${formatDate(c.cancelledOn)}${c.reason ? ` · ${c.reason}` : ""}`
                              : c.status === "DEPOSITED" && c.depositedOn
                                ? formatDate(c.depositedOn)
                                : ""}
                      </span>
                    </TD>
                    <TD className="text-sm">
                      {c.entry ? (
                        <Link href={`/w/${ws}/transactions/${c.entry.id}`} className="text-primary hover:underline">
                          {c.entry.number}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">Not yet</span>
                      )}
                      {c.entryGone && <span className="block text-xs text-expense">Entry {c.entry?.status === "REJECTED" ? "rejected" : "reversed"}</span>}
                      {c.bounceEntry && (
                        <Link href={`/w/${ws}/transactions/${c.bounceEntry.id}`} className="block text-xs text-primary hover:underline">
                          Charges {c.bounceEntry.number}
                        </Link>
                      )}
                    </TD>
                    <TD className="pr-6 text-right">
                      <ChequeActions workspaceId={ws} cheque={c} today={reg.today} currency={ctx.workspace.defaultCurrency} can={{ create: canCreate, reverse: ctx.permissions.has("TRANSACTION_REVERSE") }} />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        ) : (
          <div className="p-6">
            <EmptyState icon={Banknote} title="No cheques here" description={status === "OPEN" ? "No cheques are waiting to clear. Record one when you receive or issue it." : "Try another filter."} action={canCreate && options.banks.length ? <Button asChild size="sm"><Link href={`/w/${ws}/cheques/new?dir=RECEIVED`}><Plus /> Record a cheque</Link></Button> : undefined} />
          </div>
        )}
      </Card>
    </>
  );
}
