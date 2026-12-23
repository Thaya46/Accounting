"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { BANK_FIELDS, bankRows, bankText, DATE_STYLES, SEPARATORS, type BankField, type LayoutSpec } from "@/lib/accounting/bank-file";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { deleteLayoutAction, saveLayoutAction } from "../../bank-actions";

type Column = LayoutSpec["columns"][number] & { key: number };
const box = "mt-0.5 size-4 accent-[var(--primary)]";
let nextKey = 1;
const keyed = (c: LayoutSpec["columns"][number]): Column => ({ ...c, key: nextKey++ });

/** Builds a bank's file layout column by column, with two made-up payments to compare with the bank's sample. */
export function LayoutEditor({ workspaceId, id, name: startName, spec: start, today }: { workspaceId: string; id?: string; name: string; spec: LayoutSpec; today: string }) {
  const router = useRouter();
  const [name, setName] = React.useState(startName);
  const [spec, setSpec] = React.useState(start);
  const [columns, setColumns] = React.useState<Column[]>(() => start.columns.map(keyed));
  const [error, setError] = React.useState<string | null>(null);
  const [saving, begin] = React.useTransition();
  const set = <K extends keyof LayoutSpec>(k: K, v: LayoutSpec[K]) => setSpec((s) => ({ ...s, [k]: v }));
  const change = (key: number, patch: Partial<Column>) => setColumns((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const move = (i: number, by: number) =>
    setColumns((cs) => {
      const next = [...cs];
      const [c] = next.splice(i, 1);
      next.splice(i + by, 0, c);
      return next;
    });
  const full: LayoutSpec = { ...spec, columns: columns.map(({ key: _k, ...c }) => c) };
  const base = `/w/${workspaceId}/payroll/settings/bank-files`;

  const rows = bankRows(full, {
    debitAccount: "012345678901", debitIfsc: "HDFC0000001", date: today, remarks: "Salary for the month",
    payments: [
      { code: "EMP-001", name: "Asha Example", account: "50100000000001", ifsc: "HDFC0000002", bank: "HDFC Bank", amount: "38250" },
      { code: "EMP-002", name: "Vikram Sample", account: "00000012345678", ifsc: "SBIN0000003", bank: "State Bank of India", amount: "214500.5" },
    ],
  });

  const act = (f: () => ReturnType<typeof saveLayoutAction>) =>
    begin(async () => {
      setError(null);
      const r = await f();
      if (r?.ok) {
        toast.success(r.message);
        router.push(base);
      } else setError(r?.message ?? "Nothing was saved. Please try again.");
    });

  return (
    <Card className="mb-6 border-primary/40">
      <CardHeader>
        <CardTitle>{id ? startName : "New layout"}</CardTitle>
        <CardDescription>Put the columns in the bank&apos;s order, with its exact headings.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-4">
          <FormField label="Name" htmlFor="bl-name" required className="sm:col-span-2">
            <Input id="bl-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="HDFC salary upload" />
          </FormField>
          <FormField label="Kind of file" htmlFor="bl-format">
            <NativeSelect id="bl-format" value={spec.format} onChange={(e) => set("format", e.target.value as LayoutSpec["format"])}>
              <option value="xlsx">Excel (.xlsx)</option>
              <option value="csv">CSV</option>
              <option value="txt">Text (.txt)</option>
            </NativeSelect>
          </FormField>
          {spec.format !== "xlsx" && (
            <FormField label="Between columns" htmlFor="bl-sep">
              <NativeSelect id="bl-sep" value={spec.separator} onChange={(e) => set("separator", e.target.value as LayoutSpec["separator"])}>
                {Object.entries(SEPARATORS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
        </div>

        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-semibold">Columns</legend>
          <ol className="space-y-2">
            {columns.map((c, i) => (
              <li key={c.key} className="grid grid-cols-[1.5rem_1fr_auto] items-center gap-2 rounded-lg border p-2 sm:grid-cols-[1.5rem_1fr_1fr_auto]">
                <span className="text-center text-xs text-muted-foreground tabular">{i + 1}</span>
                <Input aria-label={`Heading of column ${i + 1}`} value={c.heading} maxLength={60} placeholder="Heading" onChange={(e) => change(c.key, { heading: e.target.value })} />
                <span className="flex gap-1 sm:order-last">
                  <Button type="button" variant="ghost" size="icon" aria-label={`Move column ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Move column ${i + 1} down`} disabled={i === columns.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove column ${i + 1}`} onClick={() => setColumns((cs) => cs.filter((x) => x.key !== c.key))}>
                    <X />
                  </Button>
                </span>
                <span className="col-span-3 grid gap-2 sm:col-span-1">
                  <NativeSelect aria-label={`What goes in column ${i + 1}`} value={c.field} onChange={(e) => change(c.key, { field: e.target.value as BankField })}>
                    {Object.entries(BANK_FIELDS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </NativeSelect>
                  {c.field === "TEXT" && <Input aria-label={`Text in column ${i + 1}`} value={c.text} maxLength={60} placeholder="The text, e.g. your client code" onChange={(e) => change(c.key, { text: e.target.value })} />}
                </span>
              </li>
            ))}
          </ol>
          <Button type="button" variant="outline" size="sm" disabled={columns.length >= 40} onClick={() => setColumns((cs) => [...cs, keyed({ field: "BLANK", heading: "", text: "" })])}>
            <Plus /> Add a column
          </Button>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-4">
          <FormField label="Dates written as" htmlFor="bl-date">
            <NativeSelect id="bl-date" value={spec.dateStyle} onChange={(e) => set("dateStyle", e.target.value as LayoutSpec["dateStyle"])}>
              {DATE_STYLES.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField label="Code for NEFT" htmlFor="bl-neft" hint="As the bank writes it.">
            <Input id="bl-neft" value={spec.neft} maxLength={12} onChange={(e) => set("neft", e.target.value)} />
          </FormField>
          <FormField label="Code for the same bank" htmlFor="bl-same" hint="Empty: the NEFT code.">
            <Input id="bl-same" value={spec.same} maxLength={12} onChange={(e) => set("same", e.target.value)} />
          </FormField>
          <FormField label="Code for RTGS" htmlFor="bl-rtgs" hint="For ₹2 lakh and more. Empty: NEFT for all.">
            <Input id="bl-rtgs" value={spec.rtgs} maxLength={12} onChange={(e) => set("rtgs", e.target.value)} />
          </FormField>
          <FormField label="Longest name" htmlFor="bl-nm" hint="Letters.">
            <Input id="bl-nm" type="number" min={10} max={140} value={spec.nameMax} onChange={(e) => set("nameMax", Number(e.target.value))} />
          </FormField>
          <FormField label="Longest remark" htmlFor="bl-rm" hint="Letters.">
            <Input id="bl-rm" type="number" min={5} max={140} value={spec.remarksMax} onChange={(e) => set("remarksMax", Number(e.target.value))} />
          </FormField>
          <div className="space-y-2 sm:col-span-2 sm:pt-6">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={spec.headings} onChange={(e) => set("headings", e.target.checked)} className={box} />
              <span>Headings on the first row</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={spec.blankSameIfsc} onChange={(e) => set("blankSameIfsc", e.target.checked)} className={box} />
              <span>Leave the IFSC empty for accounts in the same bank</span>
            </label>
          </div>
        </div>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">How it will look, with made-up names</h3>
          {spec.format === "xlsx" ? (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-xs">
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className={spec.headings && i === 0 ? "bg-muted font-semibold" : "border-t"}>
                      {r.map((v, j) => (
                        <td key={j} className="whitespace-nowrap px-2 py-1.5">
                          {v || "\u00a0"}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <pre className="overflow-x-auto rounded-lg border bg-muted p-3 text-xs">{bankText(full, rows)}</pre>
          )}
        </section>

        {error && <Alert variant="danger">{error}</Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" loading={saving} onClick={() => act(() => saveLayoutAction(workspaceId, { id, name, spec: full }))}>
            Save the layout
          </Button>
          <Button asChild variant="ghost">
            <Link href={base}>Cancel</Link>
          </Button>
          {id && (
            <Button type="button" variant="ghost" className="text-expense" disabled={saving} onClick={() => act(() => deleteLayoutAction(workspaceId, id))}>
              <Trash2 /> Delete
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
