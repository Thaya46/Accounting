import Link from "next/link";
import { Plus } from "lucide-react";
import { prisma } from "@/lib/db";
import { fileLayouts } from "@/lib/accounting/salary-bank";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LayoutEditor } from "@/app/w/[workspaceId]/payroll/settings/bank-files/editor";

/** The bank file layouts, shared by salaries and supplier payments; `base` is the page they are shown on. */
export async function BankLayouts({ workspaceId, base, today, edit, copy }: { workspaceId: string; base: string; today: string; edit?: string; copy?: string }) {
  const layouts = await fileLayouts(prisma, workspaceId);
  const own = edit ? layouts.find((l) => l.own && l.key === edit) : null;
  const from = copy ? layouts.find((l) => l.key === copy) : null;
  return (
    <>
      {(own || from) && <LayoutEditor key={own?.key ?? `copy-${from!.key}`} workspaceId={workspaceId} base={base} id={own?.key} name={own?.name ?? ""} spec={(own ?? from)!.spec} today={today} />}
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
