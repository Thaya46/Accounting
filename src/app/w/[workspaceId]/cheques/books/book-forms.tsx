"use client";

import * as React from "react";
import Link from "next/link";
import { Printer, RotateCcw } from "lucide-react";
import { DEFAULT_LAYOUT, type ChequeLayoutValues } from "@/lib/accounting/cheque-layout";
import { amountInWords } from "@/lib/accounting/invoice-math";
import { ChequeFace, chequeFigures, LEAF } from "@/components/cheques/cheque-face";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveBookAction, saveLayoutAction } from "../actions";

type Bank = { id: string; name: string };

export function BookForm({ workspaceId, banks }: { workspaceId: string; banks: Bank[] }) {
  return (
    <ActionForm customMessage action={saveBookAction.bind(null, workspaceId)} className="grid gap-3 sm:grid-cols-2">
      <p className="text-sm font-medium sm:col-span-2">Add a cheque book</p>
      <FormField label="Bank account" htmlFor="b-bank" required className="sm:col-span-2">
        <NativeSelect id="b-bank" name="accountId" required>
          {banks.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="First leaf" htmlFor="b-first" required>
        <Input id="b-first" name="firstNumber" required inputMode="numeric" pattern="\d{1,10}" className="font-mono" placeholder="000101" />
      </FormField>
      <FormField label="Last leaf" htmlFor="b-last" required>
        <Input id="b-last" name="lastNumber" required inputMode="numeric" pattern="\d{1,10}" className="font-mono" placeholder="000150" />
      </FormField>
      <FormField label="Label" htmlFor="b-label" className="sm:col-span-2">
        <Input id="b-label" name="label" maxLength={60} placeholder="e.g. Received March 2026" />
      </FormField>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <SubmitButton>Add the cheque book</SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}

const GROUPS: { title: string; fields: { key: keyof ChequeLayoutValues; label: string }[] }[] = [
  { title: "Date boxes", fields: [{ key: "dateX", label: "Left" }, { key: "dateY", label: "Top" }, { key: "dateGap", label: "Box width" }] },
  { title: "Payee", fields: [{ key: "payeeX", label: "Left" }, { key: "payeeY", label: "Top" }, { key: "payeeWidth", label: "Width" }] },
  { title: "Amount in words, first line", fields: [{ key: "wordsX", label: "Left" }, { key: "wordsY", label: "Top" }, { key: "wordsWidth", label: "Width" }] },
  { title: "Amount in words, second line", fields: [{ key: "words2X", label: "Left" }, { key: "words2Y", label: "Top" }] },
  { title: "Amount in figures", fields: [{ key: "figuresX", label: "Left" }, { key: "figuresY", label: "Top" }] },
  { title: "A/C Payee crossing", fields: [{ key: "crossX", label: "Left" }, { key: "crossY", label: "Top" }] },
  { title: "Signatory", fields: [{ key: "signX", label: "Left" }, { key: "signY", label: "Top" }] },
  { title: "Move everything (printer offset)", fields: [{ key: "offsetX", label: "Right" }, { key: "offsetY", label: "Down" }] },
];

export function LayoutEditor(props: { workspaceId: string; banks: Bank[]; layouts: Record<string, ChequeLayoutValues>; initialBank: string; company: string; today: string; canManage: boolean }) {
  const [bank, setBank] = React.useState(props.initialBank);
  const [values, setValues] = React.useState<Record<string, string>>(() => strings(props.layouts[props.initialBank]));
  const box = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(0.5);
  React.useEffect(() => {
    const el = box.current;
    if (!el) return;
    const mmPx = 96 / 25.4;
    const fit = () => setScale(Math.min(1, el.clientWidth / (LEAF.width * mmPx)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const layout = Object.fromEntries(Object.entries(DEFAULT_LAYOUT).map(([k, d]) => [k, Number.isFinite(Number(values[k])) && values[k] !== "" ? Number(values[k]) : d])) as ChequeLayoutValues;
  const sample = { date: props.today, payee: "Sample Supplier Private Limited", words: amountInWords("123456.50"), figures: chequeFigures("123456.50"), accountPayee: true, company: props.company };
  const choose = (id: string) => (setBank(id), setValues(strings(props.layouts[id])));
  return (
    <div className="space-y-4">
      {props.banks.length > 1 && (
        <FormField label="Bank account" htmlFor="l-bank">
          <NativeSelect id="l-bank" value={bank} onChange={(e) => choose(e.target.value)}>
            {props.banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
      )}
      <div ref={box} className="overflow-hidden rounded-lg border bg-muted/40" style={{ height: `${LEAF.height * (96 / 25.4) * scale}px` }} aria-label="Preview of a printed cheque with sample details" role="img">
        <div style={{ transform: `scale(${scale})`, transformOrigin: "left top" }}>
          <ChequeFace layout={layout} data={sample} outline />
        </div>
      </div>
      <ActionForm key={bank} customMessage action={saveLayoutAction.bind(null, props.workspaceId, bank)} className="space-y-4">
        <fieldset disabled={!props.canManage} className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
          {GROUPS.map((g) => (
            <div key={g.title} className="min-w-0">
              <p className="mb-1 text-xs font-medium text-muted-foreground">{g.title}</p>
              <div className="flex gap-2">
                {g.fields.map((f) => (
                  <label key={f.key} className="min-w-0 flex-1 text-xs">
                    <span className="mb-0.5 block text-muted-foreground">{f.label}</span>
                    <Input name={f.key} inputMode="decimal" className="h-8 tabular" value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
                  </label>
                ))}
              </div>
            </div>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          {props.canManage && <SubmitButton>Save the layout</SubmitButton>}
          {props.canManage && (
            <Button type="button" variant="ghost" onClick={() => setValues(strings(DEFAULT_LAYOUT))}>
              <RotateCcw /> Standard positions
            </Button>
          )}
          <Button asChild variant="outline">
            <Link href={`/print/${props.workspaceId}/cheque/test?bank=${bank}`} target="_blank">
              <Printer /> Print a test
            </Link>
          </Button>
          <ActionMessage />
        </div>
        <p className="text-xs text-muted-foreground">Save first, then print a test on plain paper and hold it against a cheque leaf in the light. Move items until they sit in place.</p>
      </ActionForm>
    </div>
  );
}

const strings = (l: ChequeLayoutValues) => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, String(v)]));
