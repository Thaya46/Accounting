import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/guards";
import { searchWorkspace } from "@/lib/search/workspace";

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
  return <section className="space-y-4">
    <h1 className="text-2xl font-semibold">Workspace search</h1>
    <form role="search" className="flex gap-2">
      <input key={q} name="q" aria-label="Search this workspace" defaultValue={q} maxLength={240} placeholder="Search records or ask for expenses last month" className="min-w-0 flex-1 rounded-md border bg-background px-3 py-2" />
      <button className="rounded-md bg-primary px-4 text-primary-foreground">Search</button>
    </form>
    {applied && <p className="text-sm text-muted-foreground">Applied filters: {applied}</p>}
    {hits.length ? <ul className="divide-y rounded-lg border bg-card">{hits.slice(0,25).map(hit =>
      <li key={hit.kind+hit.id}><Link className="block space-y-1 p-4 hover:bg-muted" href={base+hit.path}>
        <span className="text-xs text-muted-foreground">{hit.kind}</span>
        <div className="font-medium">{hit.title}</div><div className="text-sm text-muted-foreground">{hit.detail}</div>
      </Link></li>)}</ul> : <p>{q ? `No results for “${q}”.` : "Enter a name, reference, or transaction description."}</p>}
    {!hits.length && page === 1 && type && intent.bounds.length > 0 && <Link className="underline" href={`${base}/transactions?${broader}`}>View {type === "income" ? "income" : type + "s"} without amount limits</Link>}
    <nav className="flex gap-6">{page>1 && <Link href={href(page-1)}>Previous</Link>}{hits.length>25 && <Link href={href(page+1)}>Next</Link>}</nav>
  </section>;
}
