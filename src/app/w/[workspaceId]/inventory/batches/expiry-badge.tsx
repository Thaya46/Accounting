import { Badge } from "@/components/ui/badge";

/** Days from `today` to `expiry` (yyyy-mm-dd); negative once it has passed. */
export function daysToExpiry(expiry: string, today: string) {
  return Math.round((Date.parse(expiry + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86_400_000);
}

/** Expired, expiring within 90 days, or fine. */
export function expiryStatus(expiry: string | null, today: string) {
  if (!expiry) return { label: "No expiry", variant: "muted" as const };
  const days = daysToExpiry(expiry, today);
  if (days < 0) return { label: "Expired", variant: "danger" as const };
  if (days <= 30) return { label: days === 0 ? "Expires today" : `${days} day${days === 1 ? "" : "s"} left`, variant: "danger" as const };
  if (days <= 90) return { label: `${days} days left`, variant: "warning" as const };
  return { label: "In date", variant: "success" as const };
}

export function ExpiryBadge({ expiry, today }: { expiry: string; today: string }) {
  const s = expiryStatus(expiry, today);
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
