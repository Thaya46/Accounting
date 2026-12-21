import Link from "next/link";
import { cn } from "@/lib/utils";

export type TdsTab = "TDS" | "TCS" | "CUSTOMER" | "SECTIONS";
const TABS: { key: TdsTab; label: string }[] = [
  { key: "TDS", label: "TDS deducted" },
  { key: "TCS", label: "TCS collected" },
  { key: "CUSTOMER", label: "TDS by customers" },
  { key: "SECTIONS", label: "Sections and rates" },
];

export function TdsTabs({ workspaceId, current, quarter }: { workspaceId: string; current: TdsTab; quarter?: string }) {
  return (
    <nav aria-label="TDS and TCS" className="mb-4 flex flex-wrap gap-2">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.key === "SECTIONS" ? `/w/${workspaceId}/tds/sections` : `/w/${workspaceId}/tds?kind=${t.key}${quarter ? `&q=${quarter}` : ""}`}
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
