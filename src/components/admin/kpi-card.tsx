import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const TONES = {
  primary: "var(--tone-blue)",
  success: "var(--income)",
  warning: "var(--tone-amber)",
  info: "var(--tone-teal)",
  muted: "var(--tone-slate)",
} as const;

export function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "primary",
  href,
}: {
  label: string;
  value: number | string;
  hint?: React.ReactNode;
  icon: LucideIcon;
  tone?: keyof typeof TONES;
  href?: string;
}) {
  const body = (
    <Card style={{ "--tone": TONES[tone] } as React.CSSProperties} className={cn("tone-card border-[color-mix(in_srgb,var(--tone)_24%,var(--border))] group relative h-full overflow-hidden p-5 transition-all duration-200", href && "hover:-translate-y-0.5 hover:border-[color-mix(in_srgb,var(--tone)_45%,transparent)] hover:shadow-card-hover")}>
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <p className="mt-2 font-display text-2xl font-bold tracking-tight sm:text-3xl">
            {typeof value === "number" ? value.toLocaleString("en-US") : value}
          </p>
        </div>
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--tone)] text-on-tone shadow-[0_8px_18px_-8px_var(--tone)]">
          <Icon className="h-5 w-5" />
        </span>
      </div>
      {hint && <div className="relative mt-3 text-xs text-muted-foreground">{hint}</div>}
    </Card>
  );
  return href ? (
    <Link href={href} className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {body}
    </Link>
  ) : (
    body
  );
}
