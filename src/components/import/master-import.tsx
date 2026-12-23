"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, Download, FileSpreadsheet, FolderOpen, RotateCcw } from "lucide-react";
import { apiFetch } from "@/lib/client/api";
import { fileToBase64 } from "@/lib/client/file";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { MasterImportResult, MasterKind, MasterPreview, MasterRow } from "@/lib/import/masters";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label, Switch } from "@/components/ui/misc";
import { Alert } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

const MAX_BYTES = 3 * 1024 * 1024;
const PAGE = 100;

const TEXT: Record<MasterKind, { title: string; one: string; many: string; description: string; dateLabel: string; list: string; listHref: string; group: string; detail: string }> = {
  ledgers: {
    title: "Import ledgers",
    one: "ledger",
    many: "ledgers",
    description: "Customers, suppliers, banks, expenses and every other ledger, with groups, GST details and opening balances, from an Excel (.xlsx) or CSV file.",
    dateLabel: "Opening balances as on",
    list: "Open the chart of accounts",
    listHref: "accounts",
    group: "Group",
    detail: "Type · code",
  },
  items: {
    title: "Import stock items",
    one: "stock item",
    many: "stock items",
    description: "Items with units, HSN, GST rate, rates, reorder level and opening stock per godown, from an Excel (.xlsx) or CSV file.",
    dateLabel: "Opening stock as on",
    list: "Open stock items",
    listHref: "inventory/items",
    group: "Stock group",
    detail: "Unit · GST · HSN · code",
  },
  bills: {
    title: "Import opening bills",
    one: "opening bill",
    many: "opening bills",
    description: "Customers' invoices and suppliers' bills that were still unpaid when you started here, from an Excel (.xlsx) or CSV file. Import the ledgers first.",
    dateLabel: "Opening balances as on",
    list: "Open bills receivable",
    listHref: "reports/bills-receivable",
    group: "Party",
    detail: "Dates",
  },
};

const STATUS: Record<MasterRow["status"], { label: string; variant: "success" | "muted" | "danger" }> = {
  new: { label: "New", variant: "success" },
  exists: { label: "Already there", variant: "muted" },
  error: { label: "Problem", variant: "danger" },
};

export function MasterImport({ workspaceId, kind, currency, today, defaultDate, fixedDate }: { workspaceId: string; kind: MasterKind; currency: string; today: string; defaultDate: string; fixedDate: string | null }) {
  const t = TEXT[kind];
  const router = useRouter();
  const input = React.useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = React.useState(false);
  const [busy, setBusy] = React.useState<"preview" | "import" | null>(null);
  const [upload, setUpload] = React.useState<{ fileName: string; file: string } | null>(null);
  const [date, setDate] = React.useState(fixedDate ?? defaultDate);
  const [preview, setPreview] = React.useState<MasterPreview | null>(null);
  const [problemsOnly, setProblemsOnly] = React.useState(false);
  const [shown, setShown] = React.useState(PAGE);
  const [result, setResult] = React.useState<MasterImportResult | null>(null);

  const money = (s: string) => s.replace(/-?\d+\.\d{2}/, (m) => formatMoney(m, currency, { decimals: true }));

  async function check(next: { fileName: string; file: string }, openingDate: string) {
    setBusy("preview");
    try {
      const p = await apiFetch<MasterPreview>(`/api/w/${workspaceId}/import/masters/${kind}/preview`, { body: { ...next, openingDate } });
      setPreview(p);
      setShown(PAGE);
      setProblemsOnly(false);
    } catch (e) {
      setPreview(null);
      toast.error(e instanceof Error ? e.message : "The file couldn't be checked.");
    } finally {
      setBusy(null);
    }
  }

  async function choose(file: File) {
    setResult(null);
    if (!/\.(xlsx|xlsm|xls|csv|txt)$/i.test(file.name)) return toast.error("Choose an Excel (.xlsx) or CSV file.");
    if (file.size > MAX_BYTES) return toast.error("The file is larger than 3 MB. Split it into smaller files.");
    if (!file.size) return toast.error("The file is empty.");
    const next = { fileName: file.name, file: await fileToBase64(file) };
    setUpload(next);
    await check(next, date);
    if (input.current) input.current.value = "";
  }

  async function run() {
    if (!upload || !preview) return;
    setBusy("import");
    try {
      const r = await apiFetch<MasterImportResult>(`/api/w/${workspaceId}/import/masters/${kind}`, { body: { ...upload, openingDate: date } });
      setResult(r);
      setPreview(null);
      setUpload(null);
      toast.success(`${r.created} ${r.created === 1 ? t.one : t.many} imported`);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The import failed. Nothing was saved.");
    } finally {
      setBusy(null);
    }
  }

  function reset() {
    setUpload(null);
    setPreview(null);
    setResult(null);
  }

  const rows = preview ? (problemsOnly ? preview.rows.filter((r) => r.status === "error") : preview.rows) : [];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <CardTitle className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-primary" /> {t.title}
            </CardTitle>
            <CardDescription>{t.description}</CardDescription>
          </div>
          <Button asChild variant="outline" size="sm">
            <a href={`/api/w/${workspaceId}/import/templates/${kind}`} download>
              <Download /> Excel template
            </a>
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`opening-${kind}`}>{t.dateLabel}</Label>
              {fixedDate ? (
                <p id={`opening-${kind}`} className="flex h-9 items-center text-sm font-medium">
                  {formatDate(fixedDate)}
                </p>
              ) : (
                <Input
                  id={`opening-${kind}`}
                  type="date"
                  className="w-44"
                  value={date}
                  max={today}
                  onChange={(e) => {
                    setDate(e.target.value);
                    if (upload && e.target.value) check(upload, e.target.value);
                  }}
                />
              )}
            </div>
            <p className="max-w-xl pb-2 text-xs text-muted-foreground">
              {fixedDate
                ? "All stock items share one opening date, set when opening stock was first entered."
                : kind !== "items"
                  ? "Usually the first day of the financial year you start keeping books in BIZACC."
                  : "All stock items share one opening date; this sets it."}
            </p>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) choose(f);
            }}
            className={cn("flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors", dragging ? "border-primary bg-accent/50" : "border-border")}
          >
            <div>
              <p className="font-medium">{upload ? upload.fileName : "Drop an .xlsx or .csv file here"}</p>
              <p className="text-sm text-muted-foreground">{upload ? "Checked below. Nothing is saved until you import." : "or choose one from your device"}</p>
            </div>
            <input
              ref={input}
              type="file"
              accept=".xlsx,.xls,.csv,text/csv"
              className="sr-only"
              id={`master-file-${kind}`}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) choose(f);
              }}
            />
            <Button type="button" variant="outline" loading={busy === "preview"} onClick={() => input.current?.click()}>
              {busy !== "preview" && <FolderOpen />} {busy === "preview" ? "Checking…" : upload ? "Choose another file" : "Choose file"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {result && (
        <Alert variant="success" title={`${result.created} ${result.created === 1 ? t.one : t.many} imported`}>
          <p>
            {[
              !result.openings ? null
                : kind === "bills" ? `${result.openings} ${result.openings === 1 ? "party's opening balance" : "parties' opening balances"} set as on ${formatDate(result.openingDate)}`
                : `${result.openings} with opening ${kind === "ledgers" ? "balances" : "stock"} as on ${formatDate(result.openingDate)}`,
              result.skipped ? `${result.skipped} already there and left as they were` : null,
              result.errors ? `${result.errors} skipped because of problems` : null,
            ]
              .filter(Boolean)
              .join("; ") || "Nothing else to report."}
          </p>
          {result.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          <Link href={`/w/${workspaceId}/${t.listHref}`} className="mt-1 inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline">
            {t.list} <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </Alert>
      )}

      {preview && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Check before importing</CardTitle>
              <CardDescription>
                {preview.fileName}
                {preview.sheet ? `, sheet “${preview.sheet}”` : ""} · {preview.rows.length} row{preview.rows.length === 1 ? "" : "s"}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="success">{preview.counts.new} new</Badge>
              <Badge variant="muted">{preview.counts.exists} already there</Badge>
              {preview.counts.error > 0 && <Badge variant="danger">{preview.counts.error} with problems</Badge>}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {preview.notes.map((n) => (
              <Alert key={n} variant="info">
                {n}
              </Alert>
            ))}
            {preview.counts.error > 0 && (
              <Alert variant="warning" title={`${preview.counts.error} row${preview.counts.error === 1 ? " has a problem" : "s have problems"} and will be skipped`}>
                Fix {preview.counts.error === 1 ? "it" : "them"} in the file and upload it again: rows already imported are recognised and left alone.
              </Alert>
            )}
            {preview.counts.error > 0 && (
              <div className="flex items-center gap-2">
                <Switch id={`problems-${kind}`} checked={problemsOnly} onCheckedChange={setProblemsOnly} />
                <Label htmlFor={`problems-${kind}`}>Show only rows with problems</Label>
              </div>
            )}
            <div className="overflow-x-auto rounded-xl border">
              <Table>
                <THead>
                  <TR>
                    <TH className="w-14">Row</TH>
                    <TH>{kind === "bills" ? "Bill" : "Name"}</TH>
                    <TH>{t.group}</TH>
                    <TH>{t.detail}</TH>
                    <TH>{kind === "bills" ? "Pending" : "Opening"}</TH>
                    <TH className="w-32">Status</TH>
                  </TR>
                </THead>
                <TBody>
                  {rows.slice(0, shown).map((r) => (
                    <TR key={r.row} className={cn(r.status === "error" && "bg-expense-soft/40")}>
                      <TD className="tabular text-muted-foreground">{r.row}</TD>
                      <TD>
                        <span className="font-medium">{r.name}</span>
                        {r.messages.length > 0 && (
                          <ul className={cn("mt-0.5 space-y-0.5 text-xs", r.status === "error" ? "text-expense" : "text-muted-foreground")}>
                            {r.messages.map((m) => (
                              <li key={m}>{m}</li>
                            ))}
                          </ul>
                        )}
                      </TD>
                      <TD>{r.group || <span className="text-muted-foreground">—</span>}</TD>
                      <TD className="text-sm text-muted-foreground">{r.detail || "—"}</TD>
                      <TD className="tabular whitespace-nowrap text-sm">{r.opening ? money(r.opening) : <span className="text-muted-foreground">—</span>}</TD>
                      <TD>
                        <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
            {rows.length > shown && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setShown((s) => s + PAGE)}>
                Show {Math.min(PAGE, rows.length - shown)} more of {rows.length - shown}
              </Button>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
              <Button type="button" variant="ghost" onClick={reset} disabled={busy !== null}>
                <RotateCcw /> Start over
              </Button>
              <Button type="button" onClick={run} loading={busy === "import"} disabled={!preview.counts.new || busy !== null}>
                Import {preview.counts.new} {preview.counts.new === 1 ? t.one : t.many}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
