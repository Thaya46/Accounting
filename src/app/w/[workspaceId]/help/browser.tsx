"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, Search } from "lucide-react";
import { HELP_AREAS, searchHelp, type HelpTopic } from "@/lib/help/topics";
import { HelpText } from "@/components/help/help-text";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";

export function HelpBrowser({ workspaceId, topics, initial = "" }: { workspaceId: string; topics: HelpTopic[]; initial?: string }) {
  const [query, setQuery] = React.useState(initial);
  const found = searchHelp(topics, query);
  const searching = found !== topics;
  const row = (t: HelpTopic, first = false) => {
    const href = t.href ?? t.paths.find((p) => !p.includes("*"));
    return (
      <details key={`${t.id}-${searching}`} open={first} className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-6 py-3.5 transition-colors hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span className="block text-sm font-medium">{t.title}</span>
            <span className="block truncate text-xs text-muted-foreground group-open:hidden">{t.about.replace(/\*\*/g, "")}</span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="max-w-3xl space-y-4 px-6 pb-6 pt-1">
          <HelpText topic={t} />
          {href && (
            <Link href={`/w/${workspaceId}${href}`} className="inline-block text-sm font-medium text-primary hover:underline">
              Go to that page
            </Link>
          )}
        </div>
      </details>
    );
  };
  return (
    <div className="space-y-6">
      <div className="relative max-w-xl">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} type="search" className="h-11 pl-9" placeholder="What do you want to do? e.g. cancel a voucher" aria-label="Search the help" />
      </div>
      {searching ? (
        <Card className="divide-y overflow-hidden">
          {found.length ? found.map((t, i) => row(t, i === 0)) : <EmptyState icon={Search} title="Nothing found" description="Try one word, such as bank, GST or leave." />}
        </Card>
      ) : (
        HELP_AREAS.map((area) => {
          const mine = topics.filter((t) => t.area === area);
          return mine.length ? (
            <Card key={area} className="overflow-hidden">
              <CardHeader>
                <CardTitle>{area}</CardTitle>
              </CardHeader>
              <div className="divide-y border-t">{mine.map((t) => row(t))}</div>
            </Card>
          ) : null;
        })
      )}
    </div>
  );
}
