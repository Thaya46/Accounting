import Link from "next/link";
import { cn } from "@/lib/utils";

/** A row of links to pick from, like the year of a statement. */
export function Chips({ label, items }: { label: string; items: { key: string; text: string; to: string; on: boolean }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <span className="text-sm text-muted-foreground">{label}</span>
      {items.map((i) => (
        <Link
          key={i.key}
          href={i.to}
          scroll={false}
          aria-current={i.on ? "true" : undefined}
          className={cn(
            "inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            i.on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
          )}
        >
          {i.text}
        </Link>
      ))}
    </div>
  );
}
