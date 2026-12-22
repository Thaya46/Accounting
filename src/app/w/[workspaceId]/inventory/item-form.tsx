"use client";

import * as React from "react";
import { GST_RATES, UQC, UQC_CODES } from "@/lib/accounting/invoice-math";
import { VALUATIONS } from "@/lib/accounting/stock-valuation";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveItemAction } from "./actions";

export type ItemValues = {
  id: string; name: string; sku: string | null; barcode?: string | null; groupId: string | null; unit: string; altUnit?: string | null; altFactor?: string | null; hsnCode: string | null; gstRate: string;
  salesRate: string | null; purchaseRate: string | null; reorderLevel: string | null; valuation: string; isActive: boolean; batchWise?: boolean; expiryDates?: boolean; serialNumbers?: boolean;
};

const NEW_GROUP = "__new";

/** Create or edit a stock item. */
export function ItemForm({ workspaceId, item, groups, unitLocked }: { workspaceId: string; item?: ItemValues; groups: { id: string; name: string }[]; unitLocked?: boolean }) {
  const [group, setGroup] = React.useState(item?.groupId ?? "");
  const p = item?.id ?? "new";
  return (
    <ActionForm action={saveItemAction.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-2">
      {item && <input type="hidden" name="id" value={item.id} />}
      <FormField label="Name" htmlFor={`i-name-${p}`} required className="sm:col-span-2">
        <Input id={`i-name-${p}`} name="name" required maxLength={120} defaultValue={item?.name} placeholder="e.g. Dell Latitude 5440 laptop" />
      </FormField>
      <FormField label="Item code" htmlFor={`i-sku-${p}`} hint="Optional: your SKU or part number.">
        <Input id={`i-sku-${p}`} name="sku" maxLength={40} defaultValue={item?.sku ?? ""} className="font-mono" />
      </FormField>
      <FormField label="Barcode" htmlFor={`i-barcode-${p}`} hint="Optional: the code on its label, to scan at the POS counter.">
        <Input id={`i-barcode-${p}`} name="barcode" maxLength={40} defaultValue={item?.barcode ?? ""} className="font-mono" inputMode="numeric" autoComplete="off" />
      </FormField>
      <FormField label="Stock group" htmlFor={`i-group-${p}`}>
        <NativeSelect id={`i-group-${p}`} name="group" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">No group</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
          <option value={NEW_GROUP}>New group…</option>
        </NativeSelect>
      </FormField>
      {group === NEW_GROUP && (
        <FormField label="New group name" htmlFor={`i-newgroup-${p}`} required className="sm:col-span-2">
          <Input id={`i-newgroup-${p}`} name="newGroup" required maxLength={80} placeholder="e.g. Laptops" />
        </FormField>
      )}
      <FormField label="Unit" htmlFor={`i-unit-${p}`} required hint={unitLocked ? "Fixed once the item has stock or vouchers." : "Quantities are always counted in this unit."}>
        <NativeSelect id={`i-unit-${p}`} name="unit" defaultValue={item?.unit ?? "NOS"} disabled={unitLocked}>
          {UQC_CODES.map((u) => (
            <option key={u} value={u}>
              {u} · {UQC[u]}
            </option>
          ))}
        </NativeSelect>
        {unitLocked && <input type="hidden" name="unit" value={item?.unit} />}
      </FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="Also sold or bought in" htmlFor={`i-alt-${p}`} hint="Optional second unit, e.g. BOX.">
          <NativeSelect id={`i-alt-${p}`} name="altUnit" defaultValue={item?.altUnit ?? ""}>
            <option value="">No second unit</option>
            {UQC_CODES.map((u) => (
              <option key={u} value={u}>
                {u} · {UQC[u]}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField label="Each one holds" htmlFor={`i-factor-${p}`} hint="Main units in one, e.g. 12.">
          <Input id={`i-factor-${p}`} name="altFactor" type="number" step="any" min="0" inputMode="decimal" className="tabular" defaultValue={item?.altFactor ? String(Number(item.altFactor)) : ""} />
        </FormField>
      </div>
      <FormField label="HSN / SAC" htmlFor={`i-hsn-${p}`}>
        <Input id={`i-hsn-${p}`} name="hsn" inputMode="numeric" pattern="\d{4}|\d{6}|\d{8}" title="4, 6 or 8 digits" maxLength={8} defaultValue={item?.hsnCode ?? ""} className="font-mono" />
      </FormField>
      <FormField label="GST %" htmlFor={`i-gst-${p}`}>
        <Input id={`i-gst-${p}`} name="gstRate" type="number" step=".01" min="0" max="99.99" list="item-gst-rates" inputMode="decimal" className="tabular" defaultValue={item ? Number(item.gstRate) : 18} />
        <datalist id="item-gst-rates">
          {GST_RATES.map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
      </FormField>
      <FormField label="Selling price" htmlFor={`i-sale-${p}`} hint="Filled in on invoices; you can change it there.">
        <Input id={`i-sale-${p}`} name="salesRate" type="number" step=".01" min="0" inputMode="decimal" className="tabular" defaultValue={item?.salesRate ?? ""} />
      </FormField>
      <FormField label="Purchase price" htmlFor={`i-buy-${p}`} hint="Filled in on bills, and used to cost stock sold before any is bought.">
        <Input id={`i-buy-${p}`} name="purchaseRate" type="number" step=".01" min="0" inputMode="decimal" className="tabular" defaultValue={item?.purchaseRate ?? ""} />
      </FormField>
      <FormField label="Reorder level" htmlFor={`i-reorder-${p}`} hint="Flagged in the stock summary at or below this.">
        <Input id={`i-reorder-${p}`} name="reorderLevel" type="number" step=".001" min="0" inputMode="decimal" className="tabular" defaultValue={item?.reorderLevel ?? ""} />
      </FormField>
      <FormField label="Valuation" htmlFor={`i-val-${p}`} hint="How closing stock and the cost of goods sold are worked out.">
        <NativeSelect id={`i-val-${p}`} name="valuation" defaultValue={item?.valuation ?? "AVERAGE"}>
          {Object.entries(VALUATIONS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <fieldset className="space-y-2 sm:col-span-2">
        <input type="hidden" name="batchSettings" value="1" />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="batchWise" defaultChecked={item?.batchWise} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
          <span>
            Keep in batches
            <span className="block text-xs text-muted-foreground">Each bill, invoice and stock journal names the batch (lot). Sales take the batch that expires first unless you pick one. Switch it on before the item is used on any voucher.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="expiryDates" defaultChecked={item?.expiryDates} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
          <span>
            Batches have expiry dates
            <span className="block text-xs text-muted-foreground">A new batch needs its expiry date, and expired batches can't be sold.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="serialNumbers" defaultChecked={item?.serialNumbers} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
          <span>
            Keep by serial number
            <span className="block text-xs text-muted-foreground">Every unit has its own number (IMEI, chassis or product serial), entered on each bill, invoice, note and stock journal, so you can trace a unit. Not with batches. Switch it on before the item is used on any voucher.</span>
          </span>
        </label>
      </fieldset>
      {item && (
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" name="active" defaultChecked={item.isActive} className="h-4 w-4 accent-[var(--primary)]" />
          Active: offered on invoices, bills and stock journals
        </label>
      )}
      <div className="sm:col-span-2">
        <SubmitButton>{item ? "Save item" : "Add item"}</SubmitButton>
      </div>
    </ActionForm>
  );
}
