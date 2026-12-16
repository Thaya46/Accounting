import Link from "next/link";
import { ArrowLeft, ArrowRight, ChevronRight, Filter, Search, SearchX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { requireWorkspace } from "@/lib/auth/guards";
import { searchWorkspace } from "@/lib/search/workspace";

export const metadata = { title: "Search" };

export default async function SearchPage({ params, searchParams }: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId);
  const input = await searchParams;
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 240) : "";
  const page = Math.min(100000, Math.max(1, parseInt(input.page ?? "", 10) || 1));
  const { hits, intent } = await searchWorkspace(ctx, q, page);
  const base = `/w/${workspaceId}`;
  const href = (n: number) => `${base}/search?q=${encodeURIComponent(q)}&page=${n}`;
  const type = intent.terms.length === 1 && ["expense", "income", "transfer"].includes(intent.terms[0]) ? intent.terms[0] : undefined;
  const broader = new URLSearchParams();
  if (type) broader.set("type", type.toUpperCase());
  if (intent.from && intent.to) {
    broader.set("range", "custom");
    broader.set("from", intent.from);
    broader.set("to", intent.to);
  }
  if (intent.mine) broader.set("by", ctx.user.id);
  const applied = [
    ...intent.bounds.map(({ comparison, amount }) => `${comparison} ${intent.currency === "INR" ? "₹" : ""}${Number(amount).toLocaleString("en-IN")}`),
    intent.from && `${intent.from} through ${intent.to}`,
  ].filter(Boolean).join(" · ");
  return (
    <section>
      <PageHeader title="Workspace search" description="Find transactions, accounts, categories and contacts, or ask in plain words, such as “expenses last month”." />
      <form role="search" className="mb-5 flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input key={q} name="q" aria-label="Search this workspace" defaultValue={q} maxLength={240} placeholder="Search records or ask for expenses last month" className="h-11 rounded-xl pl-10" />
        </div>
        <Button type="submit" size="lg" className="h-11">
          Search
        </Button>
      </form>
      {applied && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Filter className="h-4 w-4" aria-hidden /> Applied filters: <Badge>{applied}</Badge>
        </p>
      )}
      <Card className="overflow-hidden">
        {hits.length ? (
          <ul className="divide-y divide-border/70">
            {hits.slice(0, 25).map((hit) => (
              <li key={hit.kind + hit.id}>
                <Link className="group flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-accent/50 focus-visible:bg-accent/60 focus-visible:outline-none" href={base + hit.path}>
                  <Badge className="hidden w-28 shrink-0 justify-center sm:inline-flex">{hit.kind}</Badge>
                  <div className="min-w-0 flex-1">
                    <span className="text-xs text-muted-foreground sm:hidden">{hit.kind}</span>
                    <p className="truncate font-medium">{hit.title}</p>
                    <p className="truncate text-sm text-muted-foreground">{hit.detail}</p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={q ? SearchX : Search}
            title={q ? `No results for “${q}”` : "What are you looking for?"}
            description={q ? "Check the spelling, or try a shorter word or an amount." : "Enter a name, reference, or transaction description."}
            action={
              page === 1 && type && intent.bounds.length > 0 ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={`${base}/transactions?${broader}`}>View {type === "income" ? "income" : type + "s"} without amount limits</Link>
                </Button>
              ) : undefined
            }
          />
        )}
      </Card>
      {(page > 1 || hits.length > 25) && (
        <nav className="mt-4 flex justify-between gap-2" aria-label="Search result pages">
          {page > 1 ? (
            <Button asChild variant="outline" size="sm">
              <Link href={href(page - 1)}>
                <ArrowLeft /> Previous
              </Link>
            </Button>
          ) : (
            <span />
          )}
          {hits.length > 25 && (
            <Button asChild variant="outline" size="sm">
              <Link href={href(page + 1)}>
                Next <ArrowRight />
              </Link>
            </Button>
          )}
        </nav>
      )}
    </section>
  );
}
