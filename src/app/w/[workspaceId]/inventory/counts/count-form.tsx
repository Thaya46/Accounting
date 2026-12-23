"use client";

import * as React from "react";
import { ScanBarcode } from "lucide-react";
import { dec, formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { parseSerials } from "@/lib/accounting/serial-rules";
import type { CountLine } from "@/lib/accounting/stock-count";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { addToCountAction, cancelCountAction, countAction, startCountAction } from "./actions";

const QTY = /^\d{1,12}(\.\d{1,3})?$/;
const qtyFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const show = (v: string) => qtyFormat.format(Number(v));
type Entry = { counted: string; serials: string; note: string };
const entryOf = (l: CountLine): Entry => ({ counted: l.counted === null ? "" : dec(l.counted).toString(), serials: l.serials.join("\n"), note: l.note ?? "" });

export function CountForm({ workspaceId, countId, godown, date, lines, items, currency }: {
  workspaceId: string; countId: string; godown: string; date: string; lines: CountLine[]; currency: string;
  /** Items that can still be added to the sheet. */
  items: { id: string; name: string; batchWise: boolean; expiryDates: boolean }[];
}) {
  const [entries, setEntries] = React.useState<Record<string, Entry>>(() => Object.fromEntries(lines.map((l) => [l.id, entryOf(l)])));
  const [changed, setChanged] = React.useState<ReadonlySet<string>>(new Set());
  const [showBooks, setShowBooks] = React.useState(true);
  const [filter, setFilter] = React.useState<"all" | "open" | "off">("all");
  const [search, setSearch] = React.useState("");
  const [scan, setScan] = React.useState("");
  const [scanned, setScanned] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [asking, setAsking] = React.useState(false);
  const [result, run, pending] = React.useActionState(countAction.bind(null, workspaceId, countId), null);
  const money = (v: string) => formatMoney(v, currency, { decimals: true });

  const get = (l: CountLine) => entries[l.id] ?? entryOf(l);
  /** What was found, or null while it isn't counted (or isn't a quantity). */
  const found = (l: CountLine) => {
    const e = get(l);
    if (l.serial) return e.serials.trim() ? String(parseSerials(e.serials).length) : e.counted === "0" ? "0" : null;
    return QTY.test(e.counted) ? e.counted : null;
  };
  const diff = (l: CountLine) => {
    const f = found(l);
    if (f === null) return null;
    if (!l.serial) return dec(f).minus(l.book);
    return dec(f).minus(l.book);
  };
  const serialsOff = (l: CountLine) => {
    if (!l.serial || found(l) === null) return { lost: [] as string[], extra: [] as string[] };
    const list = parseSerials(get(l).serials);
    return { lost: l.bookSerials.filter((s) => !list.includes(s)), extra: list.filter((s) => !l.bookSerials.includes(s)) };
  };
  const off = (l: CountLine) => {
    const d = diff(l);
    if (d === null) return false;
    const s = serialsOff(l);
    return !d.isZero() || s.lost.length > 0 || s.extra.length > 0;
  };
  const wrong = lines.filter((l) => !l.serial && get(l).counted !== "" && !QTY.test(get(l).counted));

  const set = (id: string, patch: Partial<Entry>) => {
    setEntries((p) => ({ ...p, [id]: { ...(p[id] ?? { counted: "", serials: "", note: "" }), ...patch } }));
    setChanged((p) => new Set(p).add(id));
    setAsking(false);
  };
  // What was sent is saved; anything typed meanwhile still counts as changed.
  const sent = React.useRef<Record<string, Entry>>({});
  const submit = (step: "save" | "book") => {
    const data = new FormData();
    data.set("step", step);
    sent.current = Object.fromEntries([...changed].map((id) => [id, entries[id]]));
    data.set("lines", JSON.stringify(lines.filter((l) => changed.has(l.id)).map((l) => ({ id: l.id, counted: found(l), serials: l.serial ? get(l).serials : undefined, note: get(l).note }))));
    React.startTransition(() => run(data));
  };
  const latest = React.useRef(entries);
  latest.current = entries;
  React.useEffect(() => {
    if (!result?.ok) return;
    setChanged((p) => new Set([...p].filter((id) => latest.current[id] !== sent.current[id])));
    setAsking(false);
  }, [result]);
  React.useEffect(() => {
    if (!changed.size) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed.size]);

  // A scanner types the code and presses Enter: a serial number is ticked off, anything else adds one.
  const onScan = () => {
    const code = scan.trim();
    if (!code) return;
    setScan("");
    const up = code.toUpperCase();
    const bySerial = lines.find((l) => l.serial && l.bookSerials.includes(up));
    if (bySerial) {
      const list = parseSerials(get(bySerial).serials);
      if (list.includes(up)) return setScanned({ ok: true, text: `${bySerial.name}: ${up} was already counted.` });
      set(bySerial.id, { serials: [...list, up].join("\n") });
      return setScanned({ ok: true, text: `${bySerial.name}: ${up} is here. ${list.length + 1} counted.` });
    }
    const is = (v: string | null | undefined) => Boolean(v) && v!.toUpperCase() === up;
    const matches = lines.filter((l) => is(l.barcode) || is(l.code) || is(l.batch?.number));
    if (!matches.length) return setScanned({ ok: false, text: `Nothing on this sheet has the code ${code}. Add the item below if it is here.` });
    if (matches.length > 1) {
      document.getElementById(`c-${matches[0].id}`)?.focus();
      return setScanned({ ok: false, text: `${matches[0].name} has ${matches.length} batches on this sheet. Enter the quantity beside the right one, or scan its batch number.` });
    }
    const l = matches[0];
    if (l.serial) {
      document.getElementById(`c-${l.id}`)?.focus();
      return setScanned({ ok: false, text: `${l.name} is counted by serial number. Scan the number on each unit.` });
    }
    const next = dec(found(l) ?? "0").plus(1).toString();
    set(l.id, { counted: next });
    setScanned({ ok: true, text: `${l.name}: ${show(next)} ${l.unit}` });
  };

  const counted = lines.filter((l) => found(l) !== null);
  const offLines = lines.filter(off);
  const valueOf = (l: CountLine) => dec(diff(l) ?? 0).times(l.rate);
  const short = offLines.reduce((s, l) => (valueOf(l).lt(0) ? s.plus(valueOf(l).neg()) : s), dec(0));
  const over = offLines.reduce((s, l) => (valueOf(l).gt(0) ? s.plus(valueOf(l)) : s), dec(0));
  const costless = offLines.filter((l) => !dec(l.rate).gt(0) && (diff(l) ?? dec(0)).gt(0));
  const term = search.trim().toLowerCase();
  const shown = lines.filter((l) => (filter === "all" || (filter === "open" ? found(l) === null : off(l))) && (!term || [l.name, l.code, l.barcode, l.batch?.number].some((x) => x?.toLowerCase().includes(term))));
  const problems = wrong.length > 0;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card>
          <CardContent className="space-y-3 pt-6">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                onScan();
              }}
            >
              <div className="relative min-w-0 flex-1">
                <ScanBarcode className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input value={scan} onChange={(e) => setScan(e.target.value)} aria-label="Scan a barcode or serial number" placeholder="Scan a barcode or serial number" className="pl-9" autoComplete="off" />
              </div>
              <Button type="submit" variant="outline">
                Count one
              </Button>
            </form>
            <p aria-live="polite" className={cn("min-h-5 text-sm", scanned && !scanned.ok ? "text-expense" : "text-muted-foreground")}>
              {scanned?.text ?? "Each scan adds one. Or type the quantities below."}
            </p>
          </CardContent>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ["all", `All (${lines.length})`],
                  ["open", `Not counted (${lines.length - counted.length})`],
                  ["off", `Differences (${offLines.length})`],
                ] as const
              ).map(([key, label]) => (
                <Button key={key} type="button" size="sm" variant={filter === key ? "default" : "outline"} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {label}
                </Button>
              ))}
              <Input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Find an item" placeholder="Find an item" className="h-8 w-full sm:ml-auto sm:w-44" />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!showBooks} onChange={(e) => setShowBooks(!e.target.checked)} className="size-4 accent-[var(--primary)]" />
              Hide what the books say while counting
            </label>
          </CardHeader>
          <div className="hidden border-y bg-muted/40 px-6 py-2 text-xs font-medium text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_6.5rem_8rem_8rem] sm:gap-3">
            <span>Item</span>
            <span className="text-right">{showBooks ? "Books" : ""}</span>
            <span className="text-right">Found</span>
            <span className="text-right">{showBooks ? "Difference" : ""}</span>
          </div>
          <ul className="divide-y">
            {shown.map((l, i) => {
              const e = get(l);
              const d = diff(l);
              const s = serialsOff(l);
              const newGroup = l.group !== (shown[i - 1]?.group ?? null) || (i === 0 && l.group);
              return (
                <React.Fragment key={l.id}>
                  {newGroup && <li className="bg-muted/30 px-6 py-1.5 text-xs font-semibold text-muted-foreground">{l.group ?? "Other items"}</li>}
                  <li className={cn("grid grid-cols-2 items-start gap-x-3 gap-y-2 px-6 py-3 sm:grid-cols-[minmax(0,1fr)_6.5rem_8rem_8rem]", off(l) && "bg-warning-soft/40")}>
                    <div className="col-span-2 min-w-0 sm:col-span-1">
                      <label htmlFor={`c-${l.id}`} className="font-medium">
                        {l.name}
                      </label>
                      <p className="text-xs text-muted-foreground">
                        {[l.code, l.batch && `Batch ${l.batch.number}`, l.batch?.expiry && `expires ${formatDate(l.batch.expiry)}`, l.loose && "Not in any batch"].filter(Boolean).join(" · ") || l.unit}
                      </p>
                    </div>
                    <p className="pt-1.5 text-sm tabular sm:text-right">
                      {showBooks && (
                        <>
                          <span className="text-muted-foreground sm:hidden">Books: </span>
                          {show(l.book)} <span className="text-xs text-muted-foreground">{l.unit}</span>
                        </>
                      )}
                    </p>
                    {l.serial ? (
                      <p className="pt-1.5 text-right text-sm tabular">{found(l) === null ? <span className="text-muted-foreground">Not counted</span> : `${found(l)} ${l.unit}`}</p>
                    ) : (
                      <Input
                        id={`c-${l.id}`}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="–"
                        className="h-9 text-right tabular"
                        value={e.counted}
                        aria-invalid={e.counted !== "" && !QTY.test(e.counted)}
                        onChange={(x) => set(l.id, { counted: x.target.value.replace(/,/g, "").trim() })}
                      />
                    )}
                    <p className={cn("col-span-2 text-right text-sm tabular sm:col-span-1 sm:pt-1.5", d === null || !showBooks ? "text-muted-foreground" : d.lt(0) ? "text-expense" : d.gt(0) ? "text-income" : "text-muted-foreground")}>
                      {showBooks && d !== null && (d.isZero() ? (s.lost.length ? "Numbers differ" : "Agrees") : `${d.gt(0) ? "+" : "−"}${show(d.abs().toString())}`)}
                      {showBooks && d !== null && !d.isZero() && dec(l.rate).gt(0) && <span className="block text-xs text-muted-foreground">{money(d.abs().times(l.rate).toFixed(2))}</span>}
                    </p>
                    {l.serial && (
                      <div className="col-span-2 space-y-2 sm:col-span-4">
                        <Textarea id={`c-${l.id}`} rows={2} className="font-mono text-xs" placeholder="Serial numbers found, one after another" value={e.serials} onChange={(x) => set(l.id, { serials: x.target.value, counted: "" })} />
                        <div className="flex flex-wrap gap-2">
                          {l.bookSerials.length > 0 && (
                            <Button type="button" size="sm" variant="outline" onClick={() => set(l.id, { serials: l.bookSerials.join("\n"), counted: "" })}>
                              All {l.bookSerials.length} are here
                            </Button>
                          )}
                          <Button type="button" size="sm" variant="outline" onClick={() => set(l.id, { serials: "", counted: "0" })}>
                            None here
                          </Button>
                        </div>
                        {showBooks && s.lost.length > 0 && <p className="text-xs break-all text-expense">Missing: {s.lost.join(", ")}</p>}
                        {showBooks && s.extra.length > 0 && <p className="text-xs break-all text-income">Not in the books here: {s.extra.join(", ")}</p>}
                      </div>
                    )}
                    {(off(l) || e.note) && showBooks && (
                      <Input aria-label={`Note on ${l.name}`} placeholder="Why it differs (optional)" maxLength={120} className="col-span-2 h-8 text-sm sm:col-span-4" value={e.note} onChange={(x) => set(l.id, { note: x.target.value })} />
                    )}
                  </li>
                </React.Fragment>
              );
            })}
            {!shown.length && <li className="px-6 py-8 text-center text-sm text-muted-foreground">{filter === "open" && !term ? "Everything on the sheet is counted." : filter === "off" && !term ? "No differences so far." : "No items match."}</li>}
          </ul>
        </Card>
        <AddItem workspaceId={workspaceId} countId={countId} items={items} />
      </div>

      <div className="space-y-6 lg:sticky lg:top-20">
        <Card>
          <CardHeader>
            <CardTitle>
              {counted.length} of {lines.length} counted
            </CardTitle>
            <CardDescription>
              Compared with the books for {godown} at the end of {formatDate(date)}.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="space-y-2 text-sm">
              <Row label="Lines that differ" value={String(offLines.length)} />
              <Row label="Missing, at cost" value={money(short.toFixed(2))} tone={short.gt(0) ? "text-expense" : undefined} />
              <Row label="Extra, at cost" value={money(over.toFixed(2))} tone={over.gt(0) ? "text-income" : undefined} />
            </dl>
            {costless.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {costless.length === 1 ? `${costless[0].name} has` : `${costless.length} items have`} no cost yet, so what is extra adds no value. Give {costless.length === 1 ? "it" : "them"} a purchase rate first if it should.
              </p>
            )}
            {problems && <Alert variant="danger">Check the quantity of {wrong[0].name}. Use a number with up to three decimals.</Alert>}
            {result && !pending && (
              <Alert variant={result.ok ? "success" : "danger"}>{result.message}</Alert>
            )}
            {asking ? (
              <div className="space-y-3 rounded-lg border p-3 text-sm">
                <p>
                  {offLines.length ? `One stock journal will change ${offLines.length} ${offLines.length === 1 ? "line" : "lines"} to what was found.` : "Nothing differs, so the books stay as they are."}
                  {lines.length > counted.length && ` ${lines.length - counted.length} ${lines.length - counted.length === 1 ? "line isn't" : "lines aren't"} counted and won't change.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" loading={pending} onClick={() => submit("book")}>
                    {offLines.length ? "Book the differences" : "Finish the count"}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>
                    Not yet
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={!changed.size || problems} loading={pending} onClick={() => submit("save")}>
                  Save so far
                </Button>
                <Button type="button" disabled={!counted.length || problems || pending} onClick={() => setAsking(true)}>
                  Finish…
                </Button>
              </div>
            )}
            {changed.size > 0 && !pending && <p className="text-xs text-muted-foreground">{changed.size} {changed.size === 1 ? "change" : "changes"} not saved yet.</p>}
            {short.gt(0) && <p className="text-xs text-muted-foreground">GST credit on goods lost, stolen, destroyed or written off has to be reversed (section 17(5)(h) of the CGST Act). Enter that with your GSTR-3B.</p>}
          </CardContent>
        </Card>
        <CancelCount workspaceId={workspaceId} countId={countId} />
      </div>
    </div>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("font-medium tabular", tone)}>{value}</dd>
    </div>
  );
}

function AddItem({ workspaceId, countId, items }: { workspaceId: string; countId: string; items: { id: string; name: string; batchWise: boolean; expiryDates: boolean }[] }) {
  const [item, setItem] = React.useState("");
  const chosen = items.find((i) => i.id === item);
  if (!items.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Found something that isn&apos;t on the sheet?</CardTitle>
      </CardHeader>
      <CardContent>
        <div onReset={() => setItem("")}>
          <ActionForm customMessage action={addToCountAction.bind(null, workspaceId, countId)} className="flex flex-wrap items-end gap-3">
            <FormField label="Item" htmlFor="x-item" required className="min-w-52 flex-1">
              <NativeSelect id="x-item" name="item" required value={item} onChange={(e) => setItem(e.target.value)}>
                <option value="">Choose an item…</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {chosen?.batchWise && (
              <FormField label="Batch number" htmlFor="x-batch" required className="w-36">
                <Input id="x-batch" name="batch" required maxLength={30} />
              </FormField>
            )}
            {chosen?.batchWise && chosen.expiryDates && (
              <FormField label="Expires on" htmlFor="x-expiry" className="w-40">
                <Input id="x-expiry" name="expiry" type="date" />
              </FormField>
            )}
            <SubmitButton variant="outline">Add to the sheet</SubmitButton>
            <ActionMessage />
          </ActionForm>
        </div>
      </CardContent>
    </Card>
  );
}

function CancelCount({ workspaceId, countId }: { workspaceId: string; countId: string }) {
  const [sure, setSure] = React.useState(false);
  return (
    <ActionForm customMessage action={cancelCountAction.bind(null, workspaceId, countId)} className="space-y-2 px-1">
      {sure ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Drop this count? The books don&apos;t change.</span>
          <SubmitButton size="sm" variant="outline">
            Cancel the count
          </SubmitButton>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSure(false)}>
            Keep it
          </Button>
        </div>
      ) : (
        <Button type="button" size="sm" variant="ghost" onClick={() => setSure(true)}>
          Cancel this count
        </Button>
      )}
      <ActionMessage />
    </ActionForm>
  );
}

export function StartCount({ workspaceId, godowns, groups, today }: { workspaceId: string; godowns: { id: string; name: string }[]; groups: { id: string; name: string }[]; today: string }) {
  return (
    <ActionForm customMessage action={startCountAction.bind(null, workspaceId)} className="grid gap-4">
      <FormField label="Godown" htmlFor="s-godown" required>
        <NativeSelect id="s-godown" name="godown" required defaultValue={godowns.length === 1 ? godowns[0].id : ""}>
          <option value="">Choose a godown…</option>
          {godowns.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="Counted on" htmlFor="s-date" required hint="Compared with the books at the end of this day.">
        <Input id="s-date" name="date" type="date" required max={today} defaultValue={today} />
      </FormField>
      {groups.length > 0 && (
        <FormField label="What to count" htmlFor="s-group">
          <NativeSelect id="s-group" name="group" defaultValue="">
            <option value="">Everything in the godown</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                Only {g.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="everything" className="mt-0.5 size-4 accent-[var(--primary)]" />
        <span>
          List every item
          <span className="block text-xs text-muted-foreground">Also those the books show none of.</span>
        </span>
      </label>
      <FormField label="Note" htmlFor="s-note">
        <Input id="s-note" name="note" maxLength={400} placeholder="e.g. Year-end count, by Ravi and Meena" />
      </FormField>
      <SubmitButton>Start the count</SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}
