import * as React from "react";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, Minus, type LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/money";
import { formatPct } from "@/lib/dashboard/format";
import { cn } from "@/lib/utils";

/**
 * Stat tile: label · value (proportional figures) · optional delta vs a named
 * period, coloured by direction × whether "up" is good, always with an arrow
 * icon and text so colour never carries the meaning alone.
 */
export function KpiCard({
  label,
  value,
  currency,
  icon: Icon,
  change,
  changeLabel,
  upIsGood = true,
  valueTone,
  tone,
  footnote,
  href,
  plain = false,
}: {
  label: string;
  value: string;
  currency: string;
  icon: LucideIcon;
  change?: number | null;
  changeLabel?: string;
  upIsGood?: boolean;
  valueTone?: "income" | "expense" | null;
  /** Card colour. Defaults to the value's own tone, then blue. */
  tone?: "income" | "expense" | "blue" | "teal" | "amber" | "violet";
  footnote?: React.ReactNode;
  href?: string;
  /** A count or other figure shown as it is, not as money. */
  plain?: boolean;
}) {
  const hasChange = typeof change === "number" && Number.isFinite(change);
  const direction = !hasChange || Math.abs(change!) < 0.05 ? 0 : change! > 0 ? 1 : -1;
  const good = direction === 0 ? null : (direction > 0) === upIsGood;
  const DeltaIcon = direction > 0 ? ArrowUpRight : direction < 0 ? ArrowDownRight : Minus;

  const colour = tone ?? valueTone ?? "blue";
  const toneVar = colour === "income" || colour === "expense" ? `var(--${colour})` : `var(--tone-${colour})`;

  const body = (
    <Card
      style={{ "--tone": toneVar } as React.CSSProperties}
      className={cn("tone-card border-[color-mix(in_srgb,var(--tone)_24%,var(--border))] group relative h-full overflow-hidden p-5 transition-all duration-200", href && "hover:-translate-y-0.5 hover:border-[color-mix(in_srgb,var(--tone)_45%,transparent)] hover:shadow-card-hover")}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <span className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--tone)] text-on-tone shadow-[0_8px_18px_-8px_var(--tone)]">
          <Icon className="h-5 w-5" aria-hidden />
        </span>
      </div>
      <p
        className={cn(
          "relative mt-3 truncate font-display text-[1.75rem] font-bold leading-none tracking-tight",
          valueTone === "income" && "text-income",
          valueTone === "expense" && "text-expense",
        )}
        title={plain ? value : formatMoney(value, currency, { decimals: true })}
      >
        {plain ? value : formatMoney(value, currency)}
      </p>
      <div className="relative mt-3 min-h-5 text-xs text-muted-foreground">
        {hasChange ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            <span className={cn("inline-flex items-center gap-0.5 font-medium", good === true && "text-income", good === false && "text-expense")}>
              <DeltaIcon className="h-3.5 w-3.5" aria-hidden />
              {formatPct(change!)}
            </span>
            <span>{changeLabel}</span>
          </span>
        ) : (
          footnote
        )}
      </div>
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
