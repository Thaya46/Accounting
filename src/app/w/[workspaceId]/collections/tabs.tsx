import Link from "next/link";
import { cn } from "@/lib/utils";

export function CollectionTabs({ workspaceId, current }: { workspaceId: string; current: "OVERDUE" | "INTEREST" }) {
  const tabs = [
    { key: "OVERDUE", label: "Overdue and reminders", href: `/w/${workspaceId}/collections` },
    { key: "INTEREST", label: "Interest on late payment", href: `/w/${workspaceId}/collections/interest` },
  ];
  return (
    <nav aria-label="Collections" className="mb-4 flex flex-wrap gap-2">
      {tabs.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === current ? "page" : undefined}
          className={cn("rounded-full border px-3 py-1.5 text-sm font-medium transition-colors", t.key === current ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
