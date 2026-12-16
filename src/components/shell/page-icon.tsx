"use client";

import { usePathname } from "next/navigation";
import { ADMIN_NAV, WORKSPACE_NAV, type NavItem, type NavTone } from "./nav";

/** The menu entry a path belongs to: the longest matching link, so /transactions/new beats /transactions. */
function matchNav(pathname: string): { icon: NavItem["icon"]; tone: NavTone } | null {
  const workspace = /^\/w\/[^/]+(\/.*)?$/.exec(pathname);
  const path = workspace ? (workspace[1] ?? "") : pathname;
  let best: { icon: NavItem["icon"]; tone: NavTone; length: number } | null = null;
  for (const section of workspace ? WORKSPACE_NAV : ADMIN_NAV) {
    for (const item of section.items) {
      const hit = path === item.href || (item.href !== "/admin" && path.startsWith(`${item.href}/`));
      if (hit && (!best || item.href.length > best.length)) best = { icon: item.icon, tone: section.tone, length: item.href.length };
    }
  }
  return best;
}

/** Page heading icon, in the same colour as its sidebar section. Renders nothing for pages outside the menu. */
export function PageIcon() {
  const match = matchNav(usePathname());
  if (!match) return null;
  const { icon: Icon, tone } = match;
  return (
    <span
      aria-hidden
      className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--tone)] text-on-tone shadow-[0_10px_22px_-10px_var(--tone)] sm:flex print:hidden"
      style={{ "--tone": `var(--tone-${tone})` } as React.CSSProperties}
    >
      <Icon className="h-[22px] w-[22px]" />
    </span>
  );
}
