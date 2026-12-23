"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, FolderOpen, Scale, Upload } from "lucide-react";
import { apiFetch } from "@/lib/client/api";
import { formatDate } from "@/lib/dates";
import { dec, Decimal, formatMoney, money2 } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { MasterRow } from "@/lib/import/masters";
import type { tallyBalances, MastersResult } from "@/lib/import/tally/masters";
import type { VoucherIssue, VoucherResult } from "@/lib/import/tally/vouchers";
import { nameKey, readTally, TallyFileError, type TallyFile, type TallyVoucher } from "@/lib/import/tally/file";
import { decodeText } from "@/lib/import/tally/xml";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

const MASTERS_AT_ONCE = 250;
const VOUCHERS_AT_ONCE = 100;
/** A request stays well under the 4.5 MB the host accepts. */
const MAX_REQUEST = 1_500_000;
const MAX_FILE = 300 * 1024 * 1024;
const PAGE = 100;
const nf = new Intl.NumberFormat("en-IN");
const many = (n: number, one: string, more = `${one}s`) => `${nf.format(n)} ${n === 1 ? one : more}`;

type Balances = Awaited<ReturnType<typeof tallyBalances>>;
type Masters = { groups: number; godowns: number; ledgers: MastersResult; items: MastersResult };
type Busy = { what: string; done: number } | null;
const KIND: Record<TallyVoucher["base"], string> = { SALES: "Sales", PURCHASE: "Purchase", RECEIPT: "Receipt", PAYMENT: "Payment", CONTRA: "Contra", JOURNAL: "Journal", CREDIT_NOTE: "Credit note", DEBIT_NOTE: "Debit note", STOCK_JOURNAL: "Stock journal" };
const NOTHING: MastersResult = { rows: [], counts: { new: 0, exists: 0, error: 0 }, created: 0, openings: 0, bills: 0 };

/** Parts of a list that each fit in one request. */
function parts<T>(rows: T[], most: number): T[][] {
  const out: T[][] = [];
  let part: T[] = [];
  let size = 0;
  for (const r of rows) {
    const s = JSON.stringify(r).length;
    if (part.length && (part.length >= most || size + s > MAX_REQUEST)) {
      out.push(part);
      part = [];
      size = 0;
    }
    part.push(r);
    size += s;
  }
  if (part.length) out.push(part);
  return out;
}
const join = (a: MastersResult, b: MastersResult): MastersResult => ({
  rows: [...a.rows, ...b.rows], counts: { new: a.counts.new + b.counts.new, exists: a.counts.exists + b.counts.exists, error: a.counts.error + b.counts.error }, created: a.created + b.created, openings: a.openings + b.openings, bills: a.bills + b.bills,
});
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

export function TallyImport({ workspaceId, currency, today, defaultDate, stockDate, canPost }: { workspaceId: string; currency: string; today: string; defaultDate: string; stockDate: string | null; canPost: boolean }) {
  const router = useRouter();
  const input = React.useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = React.useState(false);
  const [busy, setBusy] = React.useState<Busy>(null);
  const [names, setNames] = React.useState("");
  const [file, setFile] = React.useState<TallyFile | null>(null);
  const [date, setDate] = React.useState(defaultDate);
  const [check, setCheck] = React.useState<Masters | null>(null);
  const [saved, setSaved] = React.useState<Masters | null>(null);
  const [vouchers, setVouchers] = React.useState<VoucherResult | null>(null);
  const [posted, setPosted] = React.useState<VoucherResult | null>(null);
  const [balances, setBalances] = React.useState<Balances | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const side = (v: string) => (dec(v).isZero() ? money("0") : `${money(money2(dec(v).abs()))} ${dec(v).gt(0) ? "Dr" : "Cr"}`);
  const post = <T,>(body: object) => apiFetch<T>(`/api/w/${workspaceId}/import/tally`, { body });

  // Leaving in the middle of an import would stop it half way.
  React.useEffect(() => {
    if (!busy) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [busy]);

  const mastersIn = (f: TallyFile) => f.ledgers.length + f.items.length + f.groups.length + f.godowns.length;

  async function masters(f: TallyFile, fileName: string, mode: "check" | "import", openingDate: string): Promise<Masters> {
    const what = mode === "check" ? "Checking ledgers and stock items" : "Importing ledgers and stock items";
    const total = Math.max(1, f.ledgers.length + f.items.length);
    let done = 0;
    setBusy({ what, done: 0 });
    const g = f.groups.length || mode === "import" ? await post<{ created: number }>({ step: "groups", mode, fileName, groups: f.groups }) : { created: 0 };
    let ledgers = NOTHING;
    const ledgerParts = parts(f.ledgers, MASTERS_AT_ONCE);
    const profit = dec(f.profit).isZero() ? undefined : f.profit;
    if (!ledgerParts.length && profit) ledgerParts.push([]);
    for (const [i, part] of ledgerParts.entries()) {
      const r = await post<MastersResult>({ step: "ledgers", mode, fileName, openingDate, groups: mode === "check" ? f.groups : [], ledgers: part, ...(i === 0 && profit ? { profit } : {}) });
      ledgers = join(ledgers, r);
      done += part.length;
      setBusy({ what, done: done / total });
    }
    let items = NOTHING;
    let godowns = 0;
    const itemParts = parts(f.items, MASTERS_AT_ONCE);
    if (!itemParts.length && f.godowns.length) itemParts.push([]);
    for (const [i, part] of itemParts.entries()) {
      const r = await post<MastersResult & { godowns: number }>({ step: "items", mode, fileName, openingDate, godowns: i === 0 ? f.godowns : [], items: part });
      items = join(items, r);
      godowns += r.godowns;
      done += part.length;
      setBusy({ what, done: done / total });
    }
    return { groups: g.created, godowns, ledgers, items };
  }

  async function voucherSteps(f: TallyFile, fileName: string, mode: "check" | "import"): Promise<VoucherResult> {
    const what = mode === "check" ? "Checking vouchers" : "Importing vouchers";
    const all: VoucherResult = { created: 0, exists: 0, errors: [], notes: {} };
    let jobId: string | undefined;
    let done = 0;
    setBusy({ what, done: 0 });
    for (const part of parts(f.vouchers, VOUCHERS_AT_ONCE)) {
      const r = await post<VoucherResult & { jobId: string | null }>({ step: "vouchers", mode, fileName, heads: f.heads, vouchers: part, ...(jobId ? { jobId } : {}), total: f.vouchers.length });
      jobId = r.jobId ?? undefined;
      all.created += r.created;
      all.exists += r.exists;
      all.errors.push(...r.errors);
      for (const [k, n] of Object.entries(r.notes)) all.notes[k] = (all.notes[k] ?? 0) + n;
      done += part.length;
      setBusy({ what, done: done / f.vouchers.length });
      if (mode === "import") setPosted({ ...all, errors: [...all.errors], notes: { ...all.notes } });
    }
    if (jobId) await post({ step: "finish", jobId, skipped: f.skipped });
    return all;
  }

  async function run(work: () => Promise<void>) {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  function clear() {
    for (const set of [setCheck, setSaved, setVouchers, setPosted, setBalances]) set(null);
    setError(null);
  }

  async function choose(list: FileList | null | undefined) {
    const files = [...(list ?? [])];
    if (input.current) input.current.value = "";
    if (!files.length) return;
    if (files.some((f) => !/\.xml$/i.test(f.name))) return void toast.error("Choose the .xml files exported from Tally.");
    if (files.reduce((s, f) => s + f.size, 0) > MAX_FILE) return void toast.error("These files are larger than 300 MB together. Export a shorter period at a time.");
    clear();
    setFile(null);
    const label = files.map((f) => f.name).join(", ").slice(0, 200);
    setNames(label);
    await run(async () => {
      setBusy({ what: "Reading the file", done: 0 });
      const texts = [];
      for (const f of files) texts.push({ name: f.name, text: decodeText(new Uint8Array(await f.arrayBuffer())) });
      const reader = readTally(texts);
      let shown = 0;
      let read: TallyFile;
      for (;;) {
        let step: ReturnType<typeof reader.next>;
        try {
          step = reader.next();
        } catch (e) {
          if (e instanceof TallyFileError) throw e;
          throw new Error("The file couldn't be read. Export it from Tally again as XML.");
        }
        if (step.done) {
          read = step.value;
          break;
        }
        // Let the page draw now and then: a year's vouchers take a while.
        if (performance.now() - shown > 80) {
          setBusy({ what: "Reading the file", done: step.value });
          await new Promise((r) => setTimeout(r));
          shown = performance.now();
        }
      }
      if (!mastersIn(read) && !read.vouchers.length) throw new Error("There are no ledgers, stock items or vouchers in this file. In Tally, export Masters or Transactions as XML.");
      setFile(read);
      // The year the first voucher falls in is when these books start.
      const first = read.from && read.from < defaultDate ? `${Number(read.from.slice(5)) >= Number(defaultDate.slice(5)) || read.from.slice(5) >= defaultDate.slice(5) ? read.from.slice(0, 4) : Number(read.from.slice(0, 4)) - 1}${defaultDate.slice(4)}` : defaultDate;
      const opening = stockDate ?? first;
      setDate(opening);
      if (mastersIn(read)) setCheck(await masters(read, label, "check", opening));
      else if (canPost) setVouchers(await voucherSteps(read, label, "check"));
    });
  }

  const importMasters = () =>
    run(async () => {
      const r = await masters(file!, names, "import", date);
      setSaved(r);
      setCheck(null);
      toast.success(`${many(r.ledgers.created, "ledger")} and ${many(r.items.created, "stock item")} imported`);
      if (file!.vouchers.length && canPost) setVouchers(await voucherSteps(file!, names, "check"));
      router.refresh();
    });

  const importVouchers = () =>
    run(async () => {
      const r = await voucherSteps(file!, names, "import");
      setPosted(r);
      setVouchers(null);
      toast.success(`${many(r.created, "voucher")} imported`);
      setBusy({ what: "Comparing balances with Tally", done: 1 });
      if (file!.ledgers.length) {
        // What each ledger should come to: its opening balance and every voucher in the file.
        const sums = new Map<string, { name: string; amount: Decimal }>(file!.ledgers.map((l) => [nameKey(l.name), { name: l.name, amount: dec(l.opening) }]));
        for (const v of file!.vouchers) for (const l of v.lines) {
          const at = sums.get(nameKey(l.ledger));
          if (at) at.amount = at.amount.plus(l.amount);
        }
        setBalances(await post<Balances>({ step: "balances", asOf: file!.to && file!.to > date ? file!.to : date, rows: [...sums.values()].map((s) => ({ name: s.name, amount: money2(s.amount) })) }));
      }
      router.refresh();
    });

  const kinds = file ? Object.entries(file.vouchers.reduce<Record<string, number>>((m, v) => ({ ...m, [v.base]: (m[v.base] ?? 0) + 1 }), {})) as [TallyVoucher["base"], number][] : [];
  const skipped = file ? Object.entries(file.skipped) : [];
  const openings = file ? file.ledgers.reduce((s, l) => s.plus(l.opening), dec(file.profit)).plus(file.items.reduce((s, i) => i.opening.reduce((t, o) => t.plus(o.value), s), new Decimal(0))) : new Decimal(0);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-primary" /> Move from Tally
          </CardTitle>
          <CardDescription>Brings in your ledgers with opening balances and unpaid bills, stock items with opening stock, and vouchers with their GST, items and bill references.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            <li>
              In TallyPrime, press <b className="text-foreground">Alt+E</b> (Export), choose <b className="text-foreground">Masters</b>, set the type to All Masters and the file format to <b className="text-foreground">XML</b>.
            </li>
            <li>
              For vouchers, export <b className="text-foreground">Transactions</b> (or the Day Book) for the period in the same way. Choose both files here together.
            </li>
            <li>Starting part-way through your books? Export the masters with closing balances as opening balances, and leave out the earlier vouchers.</li>
          </ol>
          <Alert>Imported vouchers are posted, and posted vouchers can only be reversed, not deleted. Try your file in a test workspace first.</Alert>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (!busy) void choose(e.dataTransfer.files);
            }}
            className={cn("flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors", dragging ? "border-primary bg-accent/50" : "border-border")}
          >
            <div className="min-w-0 max-w-full">
              <p className="break-words font-medium">{names || "Drop Tally's .xml files here"}</p>
              <p className="text-sm text-muted-foreground">{names ? "Read on this device. Nothing is saved until you import." : "or choose them from your device"}</p>
            </div>
            <input ref={input} type="file" multiple accept=".xml,text/xml,application/xml" className="sr-only" id="tally-files" aria-label="Tally XML files" onChange={(e) => void choose(e.target.files)} />
            <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => input.current?.click()}>
              <FolderOpen /> {names ? "Choose other files" : "Choose files"}
            </Button>
          </div>
          {busy && (
            <div role="status" className="space-y-1.5">
              <div className="flex justify-between text-sm">
                <span>{busy.what}…</span>
                <span className="tabular text-muted-foreground">{Math.round(busy.done * 100)}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.round(busy.done * 100)}%` }} />
              </div>
              {/Importing/.test(busy.what) && <p className="text-xs text-muted-foreground">Keep this page open until it finishes.</p>}
            </div>
          )}
          {error && (
            <Alert variant="danger">
              {error} {(saved || posted) && "What was imported before this is saved: choose the files again to go on, and it will be skipped."}
            </Alert>
          )}
        </CardContent>
      </Card>

      {file && (
        <Card>
          <CardHeader>
            <CardTitle>In {file.company ? `“${file.company}”` : "the file"}</CardTitle>
            {file.from && (
              <CardDescription>
                Vouchers from {formatDate(file.from)} to {formatDate(file.to!)}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[["Ledgers", file.ledgers.length], ["Stock items", file.items.length], ["Your own groups", file.groups.length], ["Vouchers", file.vouchers.length]].map(([label, n]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="text-xl font-semibold tabular">{nf.format(n as number)}</dd>
                </div>
              ))}
            </dl>
            {kinds.length > 0 && <p className="text-sm">{kinds.map(([k, n]) => `${KIND[k]} ${nf.format(n)}`).join(" · ")}</p>}
            {skipped.length > 0 && (
              <p className="text-sm text-muted-foreground">
                Left out: {skipped.map(([k, n]) => `${k} ${nf.format(n)}`).join(", ")}. These don&apos;t post to ledgers{skipped.some(([k]) => /Note|Physical|Rejections|Material/.test(k)) ? "; stock moved only by them isn't counted, so compare your stock summary with Tally's" : ""}.
              </p>
            )}
            {file.guessed.length > 0 && <Alert variant="warning">The file doesn&apos;t say what kind of voucher {file.guessed.slice(0, 5).map((g) => `“${g}”`).join(", ")} {file.guessed.length === 1 ? "is" : "are"}, so it was taken from the name. Choose the masters file along with the vouchers to be sure.</Alert>}
            {file.cut && <Alert variant="warning">The file stops in the middle of a record, so something at its end is missing. Export it again.</Alert>}
            {mastersIn(file) > 0 && !openings.isZero() && <Alert variant="warning">Opening balances in the file differ by {side(money2(openings))}. The difference goes to Opening Balance Equity.</Alert>}
          </CardContent>
        </Card>
      )}

      {file && check && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-4">
            <div className="space-y-1.5">
              <CardTitle>1. Ledgers and stock items</CardTitle>
              <CardDescription>
                {[many(check.ledgers.counts.new, "new ledger"), many(check.ledgers.bills, "unpaid bill"), many(check.items.counts.new, "new stock item"), check.groups ? many(check.groups, "new group") : "", check.godowns ? many(check.godowns, "new godown") : ""].filter(Boolean).join(" · ")}
                {check.ledgers.counts.exists + check.items.counts.exists > 0 && ` · ${nf.format(check.ledgers.counts.exists + check.items.counts.exists)} already here`}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="tally-date">Opening balances as on</Label>
                {stockDate ? (
                  <p id="tally-date" className="flex h-9 items-center text-sm font-medium">{formatDate(stockDate)}</p>
                ) : (
                  <Input
                    id="tally-date"
                    type="date"
                    className="w-44"
                    value={date}
                    max={today}
                    disabled={Boolean(busy)}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDate(next);
                      if (next) void run(async () => setCheck(await masters(file, names, "check", next)));
                    }}
                  />
                )}
              </div>
              <Button onClick={importMasters} disabled={Boolean(busy) || !date}>
                Import ledgers and items
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <Rows title="Ledgers" rows={check.ledgers.rows} money={money} />
            <Rows title="Stock items" rows={check.items.rows} money={money} />
          </CardContent>
        </Card>
      )}

      {saved && (
        <Alert variant="success" title="Ledgers and stock items are in">
          {many(saved.ledgers.created, "ledger")}, {many(saved.ledgers.bills, "unpaid bill")} and {many(saved.items.created, "stock item")} imported as on {formatDate(date)}.
          {saved.ledgers.counts.error + saved.items.counts.error > 0 && ` ${nf.format(saved.ledgers.counts.error + saved.items.counts.error)} with problems were left out.`}{" "}
          <Link href={`/w/${workspaceId}/accounts`} className="font-medium underline underline-offset-2">Open ledgers</Link>
        </Alert>
      )}

      {file && vouchers && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-4">
            <div className="space-y-1.5">
              <CardTitle>{mastersIn(file) ? "2. Vouchers" : "Vouchers"}</CardTitle>
              <CardDescription>
                {many(vouchers.created, "voucher")} ready to import{vouchers.exists ? ` · ${nf.format(vouchers.exists)} already imported` : ""}
                {vouchers.errors.length ? ` · ${nf.format(vouchers.errors.length)} with problems` : ""}
              </CardDescription>
            </div>
            <Button onClick={importVouchers} disabled={Boolean(busy) || !vouchers.created}>
              Import {many(vouchers.created, "voucher")}
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            <Notes notes={vouchers.notes} />
            <Issues errors={vouchers.errors} />
            {!vouchers.errors.length && !Object.keys(vouchers.notes).length && <p className="text-sm text-muted-foreground">Every voucher balances and names ledgers and items that are here.</p>}
          </CardContent>
        </Card>
      )}

      {file && !canPost && file.vouchers.length > 0 && <Alert variant="warning">Vouchers from Tally come in posted. You need permission to post transactions to import them.</Alert>}

      {posted && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-income" /> {many(posted.created, "voucher")} imported
            </CardTitle>
            <CardDescription>
              {posted.exists > 0 && `${nf.format(posted.exists)} were already here and were skipped. `}
              {posted.errors.length > 0 && `${nf.format(posted.errors.length)} couldn't be imported. `}
              <Link href={`/w/${workspaceId}/daybook`} className="font-medium text-primary underline-offset-2 hover:underline">Open the day book</Link>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!busy && <Notes notes={posted.notes} />}
            <Issues errors={posted.errors} />
            {balances && (
              <div className="space-y-3">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <Scale className="h-4 w-4 text-primary" /> {balances.different.length ? `${many(balances.different.length + balances.more, "ledger balance")} differ from the file` : `All ${many(balances.same, "ledger balance")} match the file`}
                </p>
                {balances.different.length > 0 && (
                  <>
                    <p className="text-sm text-muted-foreground">Vouchers that couldn&apos;t be imported, or entries made here, explain a difference.</p>
                    <div className="max-h-96 overflow-auto rounded-md border">
                      <Table>
                        <THead>
                          <TR>
                            <TH>Ledger</TH>
                            <TH className="text-right">In the file</TH>
                            <TH className="text-right">Here</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {balances.different.map((d) => (
                            <TR key={d.name}>
                              <TD>{d.id ? <Link href={`/w/${workspaceId}/accounts/${d.id}`} className="hover:text-primary hover:underline">{d.name}</Link> : d.name}</TD>
                              <TD className="text-right tabular">{side(d.file)}</TD>
                              <TD className="text-right tabular">{d.here ? side(d.here) : "Not here"}</TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </div>
                  </>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

const STATUS: Record<MasterRow["status"], { label: string; variant: "success" | "muted" | "danger" }> = {
  new: { label: "New", variant: "success" }, exists: { label: "Already there", variant: "muted" }, error: { label: "Left out", variant: "danger" },
};

/** Rows with something to say first, then the rest. */
function Rows({ title, rows, money }: { title: string; rows: MasterRow[]; money: (v: string) => string }) {
  const [shown, setShown] = React.useState(PAGE);
  const [notesOnly, setNotesOnly] = React.useState(false);
  if (!rows.length) return null;
  const rank = (r: MasterRow) => (r.status === "error" ? 0 : r.messages.length ? 1 : 2);
  const list = rows.map((r, i) => ({ r, i })).filter(({ r }) => !notesOnly || r.messages.length).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i);
  const noted = rows.filter((r) => r.messages.length).length;
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {noted > 0 && noted < rows.length && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={notesOnly} onChange={(e) => setNotesOnly(e.target.checked)} className="size-4 accent-[var(--primary)]" /> Only those with a note ({nf.format(noted)})
          </label>
        )}
      </div>
      <div className="max-h-[28rem] overflow-auto rounded-md border">
        <Table>
          <THead>
            <TR>
              <TH>Name</TH>
              <TH>Group</TH>
              <TH>Details</TH>
              <TH className="text-right">Opening</TH>
              <TH>Status</TH>
            </TR>
          </THead>
          <TBody>
            {list.slice(0, shown).map(({ r, i }) => (
              <TR key={i} className="align-top">
                <TD className="font-medium">{r.name}</TD>
                <TD>{r.group}</TD>
                <TD className="text-sm text-muted-foreground">
                  {r.detail}
                  {r.messages.map((m) => (
                    <span key={m} className={cn("block", r.status === "error" ? "text-expense" : "text-warning")}>{m}</span>
                  ))}
                </TD>
                <TD className="whitespace-nowrap text-right tabular">{r.opening ? r.opening.replace(/-?\d+\.\d{2}/, money) : "—"}</TD>
                <TD>
                  <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
      {list.length > shown && (
        <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE * 5)}>
          Show more ({nf.format(list.length - shown)} left)
        </Button>
      )}
    </section>
  );
}

function Notes({ notes }: { notes: Record<string, number> }) {
  const list = Object.entries(notes).sort((a, b) => b[1] - a[1]);
  if (!list.length) return null;
  return (
    <ul className="space-y-1.5 text-sm">
      {list.map(([text, n]) => (
        <li key={text} className="flex gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
          <span>
            {text} <span className="text-muted-foreground">({many(n, "voucher")})</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Problems, with the vouchers that share one together. */
function Issues({ errors }: { errors: VoucherIssue[] }) {
  if (!errors.length) return null;
  const groups = new Map<string, VoucherIssue[]>();
  for (const e of errors) groups.set(e.message, [...(groups.get(e.message) ?? []), e]);
  const list = [...groups].sort((a, b) => b[1].length - a[1].length);
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">Vouchers that can&apos;t be imported</h3>
      <div className="max-h-96 overflow-auto rounded-md border">
        <Table>
          <THead>
            <TR>
              <TH>Problem</TH>
              <TH>Vouchers</TH>
            </TR>
          </THead>
          <TBody>
            {list.slice(0, 200).map(([text, of]) => (
              <TR key={text} className="align-top">
                <TD>{text}</TD>
                <TD className="text-sm text-muted-foreground">
                  {of.slice(0, 6).map((e) => `${e.type} ${e.number}${e.date ? ` (${formatDate(e.date)})` : ""}`).join(", ")}
                  {of.length > 6 && ` and ${nf.format(of.length - 6)} more`}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </section>
  );
}
