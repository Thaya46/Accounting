import Link from "next/link";
import { cn } from "@/lib/utils";

export function SupplierTabs({ workspaceId, current, canManage }: { workspaceId: string; current: "PAYMENTS" | "SUPPLIERS" | "LAYOUTS"; canManage: boolean }) {
  const tabs = [
    { key: "PAYMENTS", label: "Payments", href: `/w/${workspaceId}/supplier-payments` },
    ...(canManage
      ? [
          { key: "SUPPLIERS", label: "Suppliers' bank accounts", href: `/w/${workspaceId}/supplier-payments/suppliers` },
          { key: "LAYOUTS", label: "Bank file layouts", href: `/w/${workspaceId}/supplier-payments/layouts` },
        ]
      : []),
  ];
  if (tabs.length === 1) return null;
  return (
    <nav aria-label="Supplier payments" className="mb-4 flex flex-wrap gap-2">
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
