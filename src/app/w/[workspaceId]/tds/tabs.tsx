import Link from "next/link";
import { cn } from "@/lib/utils";

export type TdsTab = "TDS" | "SALARY" | "TCS" | "CUSTOMER" | "SECTIONS";
const TABS: { key: TdsTab; label: string }[] = [
  { key: "TDS", label: "TDS deducted" },
  { key: "SALARY", label: "TDS on salaries" },
  { key: "TCS", label: "TCS collected" },
  { key: "CUSTOMER", label: "TDS by customers" },
  { key: "SECTIONS", label: "Sections and rates" },
];

/** The salary tab shows only to people who manage payroll. */
export function TdsTabs({ workspaceId, current, quarter, salary }: { workspaceId: string; current: TdsTab; quarter?: string; salary: boolean }) {
  const href = (key: TdsTab) =>
    key === "SECTIONS" ? `/w/${workspaceId}/tds/sections`
      : key === "SALARY" ? `/w/${workspaceId}/tds/salary${quarter ? `?q=${quarter}` : ""}`
      : `/w/${workspaceId}/tds?kind=${key}${quarter ? `&q=${quarter}` : ""}`;
  return (
    <nav aria-label="TDS and TCS" className="mb-4 flex flex-wrap gap-2">
      {TABS.filter((t) => salary || t.key !== "SALARY").map((t) => (
        <Link
          key={t.key}
          href={href(t.key)}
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
