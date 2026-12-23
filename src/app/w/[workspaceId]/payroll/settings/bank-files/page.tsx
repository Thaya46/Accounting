import Link from "next/link";
import { ArrowLeft, Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/dates";
import { fileLayouts } from "@/lib/accounting/salary-bank";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/feedback";
import { LayoutEditor } from "./editor";

export const metadata = { title: "Bank file layouts" };

export default async function BankFiles({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string; copy?: string }> }) {
  const { workspaceId: ws } = await params;
  const { edit, copy } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const layouts = await fileLayouts(prisma, ws);
  const own = edit ? layouts.find((l) => l.own && l.key === edit) : null;
  const from = copy ? layouts.find((l) => l.key === copy) : null;
  const base = `/w/${ws}/payroll/settings/bank-files`;
  return (
    <>
      <Link href={`/w/${ws}/payroll/settings`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Payroll settings
      </Link>
      <PageHeader title="Bank file layouts" description="Every bank wants its own columns. Open your bank's sample file or its guide for bulk payments, and copy the columns here in the same order." />
      {(own || from) && <LayoutEditor key={own?.key ?? `copy-${from!.key}`} workspaceId={ws} id={own?.key} name={own?.name ?? ""} spec={(own ?? from)!.spec} today={todayInTimeZone(ctx.workspace.timeZone)} />}
      <Card>
        <CardHeader>
          <CardTitle>Layouts</CardTitle>
          <CardDescription>Try a new layout with one small payment first: a bank refuses the whole file when one column is wrong.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y text-sm">
            {layouts.map((l) => (
              <li key={l.key} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 max-w-2xl">
                  <span className="font-medium">{l.name}</span> <Badge variant={l.own ? "info" : "muted"}>{l.own ? "Yours" : "Built in"}</Badge>
                  <span className="block text-xs text-muted-foreground">{l.note || l.spec.columns.map((c) => c.heading || "(blank)").join(", ")}</span>
                </div>
                <span className="flex gap-2">
                  {l.own && (
                    <Button asChild variant="outline" size="sm">
                      <Link href={`${base}?edit=${l.key}`}>Edit</Link>
                    </Button>
                  )}
                  <Button asChild variant="ghost" size="sm">
                    <Link href={`${base}?copy=${l.key}`}>
                      <Plus /> Copy to a new one
                    </Link>
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </>
  );
}
