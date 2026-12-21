import Link from "next/link";
import { cn } from "@/lib/utils";
import type { ChequeStatus } from "@/lib/accounting/cheques";

export const STATUS_BADGE: Record<ChequeStatus, "muted" | "info" | "warning" | "success" | "danger" | "secondary"> = {
  PDC: "warning",
  ISSUED: "info",
  IN_HAND: "info",
  DEPOSITED: "info",
  CLEARED: "success",
  BOUNCED: "danger",
  CANCELLED: "muted",
};

export function ChequeTabs({ workspaceId, current }: { workspaceId: string; current: "REGISTER" | "BOOKS" }) {
  const tabs = [
    { key: "REGISTER", label: "Cheque register", href: `/w/${workspaceId}/cheques` },
    { key: "BOOKS", label: "Cheque books and printing", href: `/w/${workspaceId}/cheques/books` },
  ];
  return (
    <nav aria-label="Cheques" className="mb-4 flex flex-wrap gap-2">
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
