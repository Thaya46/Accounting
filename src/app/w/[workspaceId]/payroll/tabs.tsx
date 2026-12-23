import Link from "next/link";
import { cn } from "@/lib/utils";

export const RUN_STATUS = {
  DRAFT: { label: "Draft", variant: "muted" },
  APPROVAL: { label: "Awaiting approval", variant: "warning" },
  POSTED: { label: "Posted", variant: "success" },
} as const;

export type PayrollTab = "RUNS" | "EMPLOYEES" | "ATTENDANCE" | "BONUS" | "GRATUITY" | "TAX" | "SETTINGS";
const TABS: { key: PayrollTab; label: string; path: string }[] = [
  { key: "RUNS", label: "Pay runs", path: "" },
  { key: "EMPLOYEES", label: "Employees", path: "/employees" },
  { key: "ATTENDANCE", label: "Attendance and leave", path: "/attendance" },
  { key: "BONUS", label: "Bonus", path: "/bonus" },
  { key: "GRATUITY", label: "Gratuity and leaving", path: "/gratuity" },
  { key: "TAX", label: "Income tax", path: "/tax" },
  { key: "SETTINGS", label: "Settings", path: "/settings" },
];

export function PayrollTabs({ workspaceId, current }: { workspaceId: string; current: PayrollTab }) {
  return (
    <nav aria-label="Payroll" className="mb-4 flex flex-wrap gap-2">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={`/w/${workspaceId}/payroll${t.path}`}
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
