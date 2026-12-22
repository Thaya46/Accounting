import Link from "next/link";
import { cn } from "@/lib/utils";

export type GstTab = "RETURNS" | "PAYMENT" | "IMPORTS" | "2B" | "ANNUAL" | "EINVOICE" | "EWAYBILL";
const TABS: { key: GstTab; label: string; path: string }[] = [
  { key: "RETURNS", label: "GSTR-1 and 3B", path: "" },
  { key: "PAYMENT", label: "Pay and file", path: "/payment" },
  { key: "IMPORTS", label: "Imports", path: "/imports" },
  { key: "2B", label: "GSTR-2B matching", path: "/2b" },
  { key: "ANNUAL", label: "Annual return", path: "/annual" },
  { key: "EINVOICE", label: "E-invoices", path: "/einvoice" },
  { key: "EWAYBILL", label: "E-way bills", path: "/ewaybill" },
];

/** Moves between the GST pages, keeping the month and registration. */
export function GstTabs({ workspaceId, current, month, registration }: { workspaceId: string; current: GstTab; month: string; registration?: string | null }) {
  const query = new URLSearchParams({ month, ...(registration ? { registration } : {}) }).toString();
  return (
    <nav aria-label="GST" className="mb-6 flex flex-wrap gap-2">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={`/w/${workspaceId}/gst${t.path}?${query}`}
          aria-current={t.key === current ? "page" : undefined}
          className={cn(
            "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
            t.key === current ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Month picker and registration choice shared by the GST pages. */
export function GstPeriod({ month, registrations, selected }: { month: string; registrations: { id: string; gstin: string }[]; selected: string | null }) {
  return (
    <form className="flex flex-wrap items-center gap-2">
      {registrations.length > 1 ? (
        <select name="registration" defaultValue={selected ?? ""} aria-label="Registration" className="h-9 rounded-lg border border-input bg-card px-2 font-mono text-sm">
          {registrations.map((r) => (
            <option key={r.id} value={r.id}>
              {r.gstin}
            </option>
          ))}
        </select>
      ) : (
        selected && <input type="hidden" name="registration" value={selected} />
      )}
      <input type="month" name="month" defaultValue={month} required aria-label="Month" className="h-9 w-44 rounded-lg border border-input bg-card px-2 text-sm" />
      <button className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted">View</button>
    </form>
  );
}
