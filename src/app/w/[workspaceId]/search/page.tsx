import Link from "next/link";
import {
  ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, Banknote, BellRing, BookOpen, Boxes, Building2, ChevronRight, CircleHelp, ClipboardList, Contact, FileMinus, FileText,
  FolderKanban, FolderTree, HandCoins, History, Landmark, ListTree, Paperclip, Receipt, ReceiptText, Repeat, ScrollText, Search, SearchX, ShoppingCart, Truck, Upload, Users, WalletCards, Warehouse, Wrench, X,
  type LucideIcon,
} from "lucide-react";
import { StatusBadge, Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { employeeOf } from "@/lib/accounting/staff";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { PermissionKey } from "@/lib/permissions";
import { CATEGORIES, isCategory, statusText, type Category } from "@/lib/search/categories";
import { didYouMean, periodText } from "@/lib/search/intent";
import { findHelp, findPages } from "@/lib/search/pages";
import { PAGE_SIZE, searchWorkspace, type Hit } from "@/lib/search/workspace";
import { cn } from "@/lib/utils";

export const metadata = { title: "Search" };

const ICONS: Record<Category, LucideIcon> = {
  sales: ReceiptText, purchases: ShoppingCart, receipts: ArrowDownLeft, payments: ArrowUpRight, transfers: ArrowLeftRight, notes: FileMinus, journals: ListTree, bills: FileText, orders: ScrollText, recurring: Repeat,
  customers: Contact, suppliers: Truck, ledgers: FolderTree, categories: ClipboardList, stock: Boxes, stockmoves: Warehouse, cheques: Banknote, supplierpayments: HandCoins, claims: Receipt, banking: Building2,
  tds: Landmark, gst: Landmark, assets: Wrench, payroll: WalletCards, projects: FolderKanban, collections: BellRing, files: Paperclip, people: Users, data: Upload, audit: History,
};
/** Categories whose amounts all run the same way, so adding them up means something. */
const TOTALS = new Set<Category>(["sales", "purchases", "receipts", "payments", "transfers", "supplierpayments", "claims", "assets"]);
/** The usual state of a record: not worth a badge on every row. */
const PLAIN = new Set(["POSTED", "ACTIVE", "MATCHED", "CREATED", "COMPLETED", "SENT", "OPEN", "FILED"]);
const BADGED = new Set(["DRAFT", "PENDING_APPROVAL", "APPROVED", "REVERSED", "REJECTED", "INVITED", "PENDING", "DISABLED", "ACCEPTED", "REVOKED", "EXPIRED", "FAILED", "PREVIEW"]);
const LOUD = new Set(["OVERDUE", "BOUNCED", "UNMATCHED"]);

const EXAMPLES: { q: string; anyOf?: PermissionKey[] }[] = [
  { q: "Sales today" }, { q: "Expenses last month" }, { q: "Receipts this week" }, { q: "Payments over 10,000" },
  { q: "Overdue bills", anyOf: ["REPORTS_VIEW"] }, { q: "Pending purchase orders", anyOf: ["TRANSACTION_VIEW"] }, { q: "Cheques this month", anyOf: ["TRANSACTION_VIEW"] }, { q: "Salary last month", anyOf: ["PAYROLL_MANAGE"] },
];

function Row({ hit, base }: { hit: Hit; base: string }) {
  const status = hit.status && !PLAIN.has(hit.status) ? hit.status : null;
  return (
    <li>
      <Link href={base + hit.path} className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-accent/50 focus-visible:bg-accent/60 focus-visible:outline-none sm:gap-4 sm:px-5">
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate font-medium">{hit.title || hit.what}</span>
            {status && (BADGED.has(status) ? <StatusBadge status={status} className="shrink-0" /> : <Badge variant={LOUD.has(status) ? "danger" : "muted"} className="shrink-0">{statusText(status)}</Badge>)}
          </span>
          <span className="block truncate text-sm text-muted-foreground">{[hit.what, hit.sub].filter(Boolean).join(" · ")}</span>
        </span>
        {(hit.amount || hit.day) && (
          <span className="shrink-0 text-right">
            {hit.amount && <span className="block font-medium tabular">{formatMoney(hit.amount.toString(), hit.currency ?? undefined)}</span>}
            {hit.day && <span className="block text-xs text-muted-foreground tabular">{formatDate(hit.day)}</span>}
          </span>
        )}
        <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 sm:block" aria-hidden />
      </Link>
    </li>
  );
}

const chip = "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const quiet = "border-border bg-card text-foreground hover:border-primary/40 hover:bg-accent/50";

export default async function SearchPage({ params, searchParams }: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ q?: string; in?: string; page?: string }>;
}) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId);
  const input = await searchParams;
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 240) : "";
  const only = isCategory(input.in) ? input.in : null;
  const page = only ? Math.min(100000, Math.max(1, parseInt(input.page ?? "", 10) || 1)) : 1;
  const me = ctx.support ? null : await employeeOf(workspaceId, ctx.user.id);
  const { intent, groups, widened, partial } = await searchWorkspace(ctx, q, { employeeId: me?.id, only, page });

  const base = `/w/${workspaceId}`;
  const href = (next: { q?: string; in?: Category | null; page?: number }) => {
    const sp = new URLSearchParams({ q: next.q ?? q });
    if (next.in) sp.set("in", next.in);
    if (next.page && next.page > 1) sp.set("page", String(next.page));
    return `${base}/search?${sp}`;
  };
  const who = { permissions: ctx.permissions, employee: Boolean(me) };
  const pages = q ? findPages(intent, who) : [];
  const help = q ? findHelp(intent, who) : [];
  const total = groups.reduce((n, g) => n + g.count, 0);
  const shown = only ? groups.filter((g) => g.key === only) : groups;
  const open = only ? shown[0] : undefined;
  const lastPage = open ? Math.ceil(open.count / PAGE_SIZE) : 1;
  const when = intent.from && intent.to ? periodText(intent.from, intent.to) : null;
  const meant = q && (!total || widened || partial) ? didYouMean(q) : null;
  const limits = intent.bounds.map(({ comparison, amount }) => `${comparison} ${formatMoney(amount, intent.currency ?? ctx.workspace.defaultCurrency)}`);
  const examples = EXAMPLES.filter((e) => !e.anyOf || e.anyOf.some((p) => ctx.permissions.has(p)));

  const tryThese = (
    <span className="flex flex-wrap justify-center gap-2">
      {examples.map((e) => (
        <Link key={e.q} href={href({ q: e.q })} className={cn(chip, quiet)}>
          {e.q}
        </Link>
      ))}
    </span>
  );

  return (
    <section>
      <PageHeader title="Workspace search" description="Looks through everything you can open here: entries, invoices, bills, orders, customers, suppliers, ledgers, stock, payroll and more." />
      <form role="search" className="mb-5 flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input key={q} name="q" aria-label="Search this workspace" defaultValue={q} maxLength={240} placeholder="A name, a number, or a question such as sales today" className="h-11 rounded-xl pl-10" />
        </div>
        <Button type="submit" size="lg" className="h-11">
          Search
        </Button>
      </form>

      {(when || limits.length > 0 || intent.mine) && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Showing
          {when && !widened && (
            <Badge>
              {when}
              {intent.anyDate && (
                <Link href={href({ q: intent.anyDate })} aria-label="Search any date" title="Search any date" className="-mr-1 rounded-full p-0.5 hover:bg-foreground/10">
                  <X className="h-3 w-3" aria-hidden />
                </Link>
              )}
            </Badge>
          )}
          {widened && <Badge>any date</Badge>}
          {limits.map((l) => (
            <Badge key={l}>{l}</Badge>
          ))}
          {intent.mine && <Badge>entered by you</Badge>}
        </p>
      )}

      {meant && (
        <p className="mb-4 text-sm">
          Did you mean{" "}
          <Link href={href({ q: meant })} className="font-medium text-primary hover:underline">
            {meant}
          </Link>
          ?
        </p>
      )}
      {(widened || partial) && (
        <Alert variant="info" className="mb-5" title={partial ? `Nothing has all of “${q}”.` : `Nothing found for ${when}.`}>
          {partial ? `These match some of the words${widened ? ", from any date" : ""}.` : "These are the latest matches from other dates."}
        </Alert>
      )}

      {groups.length > 0 && (
        <nav aria-label="Categories" className="-mx-4 mb-5 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
          <Link href={href({ in: null })} aria-current={only ? undefined : "page"} className={cn(chip, only ? quiet : "border-primary bg-primary text-primary-foreground")}>
            All <span className="tabular opacity-80">{total.toLocaleString("en-IN")}</span>
          </Link>
          {groups.map((g) => (
            <Link key={g.key} href={href({ in: g.key })} aria-current={only === g.key ? "page" : undefined} className={cn(chip, only === g.key ? "border-primary bg-primary text-primary-foreground" : quiet)}>
              {CATEGORIES[g.key].label} <span className="tabular opacity-80">{g.count.toLocaleString("en-IN")}</span>
            </Link>
          ))}
        </nav>
      )}

      {(pages.length > 0 || help.length > 0) && !only && (
        <div className="mb-5 flex flex-wrap items-center gap-2" role="group" aria-label="Pages and help">
          <span className="text-sm text-muted-foreground">Go to</span>
          {pages.map((p) => (
            <Link key={p.path} href={base + p.path} className={cn(chip, quiet, "py-1")}>
              <BookOpen className="h-3.5 w-3.5 text-muted-foreground" aria-hidden /> {p.label}
            </Link>
          ))}
          {help.map((t) => (
            <Link key={t.id} href={`${base}/help?q=${encodeURIComponent(t.title)}`} className={cn(chip, quiet, "py-1")}>
              <CircleHelp className="h-3.5 w-3.5 text-muted-foreground" aria-hidden /> Help: {t.title}
            </Link>
          ))}
        </div>
      )}

      {shown.length > 0 ? (
        <div className="grid grid-cols-1 gap-5">
          {shown.map((g) => {
            const { label, tone } = CATEGORIES[g.key];
            const Icon = ICONS[g.key];
            return (
              <Card key={g.key} className="overflow-hidden">
                <div className="flex items-center gap-3 border-b border-border/70 px-4 py-3 sm:px-5">
                  <span style={{ "--tone": `var(--tone-${tone})` } as React.CSSProperties} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--tone)_14%,transparent)] text-[var(--tone)]">
                    <Icon className="h-[18px] w-[18px]" aria-hidden />
                  </span>
                  <h2 className="min-w-0 flex-1 truncate text-[15.5px] font-bold leading-tight">
                    {label} <span className="ml-1 text-sm font-medium text-muted-foreground tabular">{g.count.toLocaleString("en-IN")}</span>
                  </h2>
                  {TOTALS.has(g.key) && g.total && (
                    <p className="shrink-0 text-right text-sm text-muted-foreground">
                      Total <span className="font-semibold text-foreground tabular">{formatMoney(g.total.toString(), ctx.workspace.defaultCurrency)}</span>
                    </p>
                  )}
                </div>
                <ul className="divide-y divide-border/70">
                  {g.hits.map((hit) => (
                    <Row key={hit.what + hit.id} hit={hit} base={base} />
                  ))}
                </ul>
                {!only && g.count > g.hits.length && (
                  <Link href={href({ in: g.key })} className="flex items-center justify-center gap-1.5 border-t border-border/70 px-5 py-2.5 text-sm font-medium text-primary transition-colors hover:bg-accent/50 focus-visible:bg-accent/60 focus-visible:outline-none">
                    See all {g.count.toLocaleString("en-IN")} <ArrowRight className="h-4 w-4" aria-hidden />
                  </Link>
                )}
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="overflow-hidden">
          {!q ? (
            <EmptyState icon={Search} title="What are you looking for?" description="Type a name, a number or an amount, or ask in plain words. For example:" action={tryThese} />
          ) : only && groups.length ? (
            <EmptyState icon={SearchX} title={`Nothing in ${CATEGORIES[only].label} for “${q}”`} action={<Button asChild variant="outline" size="sm"><Link href={href({ in: null })}>Show all categories</Link></Button>} />
          ) : (
            <EmptyState icon={SearchX} title={when && !intent.terms.length ? `Nothing found for ${when}` : `No results for “${q}”`} description="Check the spelling, or try fewer words. These work too:" action={tryThese} />
          )}
        </Card>
      )}

      {open && open.count > PAGE_SIZE && (
        <nav className="mt-4 flex items-center justify-between gap-2" aria-label="Search result pages">
          {page > 1 ? (
            <Button asChild variant="outline" size="sm">
              <Link href={href({ in: only, page: page - 1 })}>
                <ArrowLeft /> Previous
              </Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-sm text-muted-foreground tabular">
            Page {Math.min(page, lastPage).toLocaleString("en-IN")} of {lastPage.toLocaleString("en-IN")}
          </span>
          {page < lastPage ? (
            <Button asChild variant="outline" size="sm">
              <Link href={href({ in: only, page: page + 1 })}>
                Next <ArrowRight />
              </Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      )}
    </section>
  );
}
