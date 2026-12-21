import { BookOpen } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { chequeBooks, chequeLayout, chequeOptions, leaf } from "@/lib/accounting/cheques";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ChequeTabs } from "../tabs";
import { BookForm, LayoutEditor } from "./book-forms";

export const metadata = { title: "Cheque books and printing" };

export default async function ChequeBooks({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ bank?: string }> }) {
  const { workspaceId: ws } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const canManage = ctx.permissions.has("ACCOUNTS_MANAGE");
  const [books, options] = await Promise.all([chequeBooks(ws), chequeOptions(ws)]);
  const layouts = Object.fromEntries(await Promise.all(options.banks.map(async (b) => [b.id, await chequeLayout(ws, b.id)] as const)));
  return (
    <>
      <PageHeader title="Cheques" description="Cheque books suggest the next leaf when you issue a cheque. The printing layout places the date, payee and amount on your bank's leaf." />
      <ChequeTabs workspaceId={ws} current="BOOKS" />
      {!options.banks.length && (
        <Alert variant="info" className="mb-4">
          Add a bank account in the chart of accounts first.
        </Alert>
      )}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Cheque books</CardTitle>
            <CardDescription>The leaves of each book you have from the bank.</CardDescription>
          </CardHeader>
          {books.length ? (
            <div className="overflow-x-auto">
              <Table className="min-w-[520px]">
                <THead>
                  <TR>
                    <TH className="pl-6">Bank</TH>
                    <TH>Leaves</TH>
                    <TH className="text-right">Used</TH>
                    <TH className="pr-6">Next leaf</TH>
                  </TR>
                </THead>
                <TBody>
                  {books.map((b) => (
                    <TR key={b.id}>
                      <TD className="pl-6">
                        {b.bank}
                        {b.label && <span className="block text-xs text-muted-foreground">{b.label}</span>}
                      </TD>
                      <TD className="font-mono text-sm">
                        {leaf(b.firstNumber)}–{leaf(b.lastNumber)}
                      </TD>
                      <TD className="text-right tabular">
                        {b.used} of {b.leaves}
                        {b.cancelled > 0 && <span className="block text-xs text-muted-foreground">{b.cancelled} cancelled</span>}
                      </TD>
                      <TD className="pr-6">{b.next ? <span className="font-mono">{leaf(b.next)}</span> : <Badge variant="muted">Used up</Badge>}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          ) : (
            <CardContent>
              <EmptyState icon={BookOpen} title="No cheque books yet" description="Add one to have the next leaf filled in for you. You can issue cheques without one too." />
            </CardContent>
          )}
          {canManage && options.banks.length > 0 && (
            <CardContent className="border-t pt-6">
              <BookForm workspaceId={ws} banks={options.banks} />
            </CardContent>
          )}
        </Card>
        {options.banks.length > 0 && (
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Printing layout</CardTitle>
              <CardDescription>
                Where each item prints, in millimetres from the leaf&rsquo;s top-left corner. Banks place them differently, so each bank account has its own layout.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <LayoutEditor workspaceId={ws} banks={options.banks} layouts={layouts} initialBank={sp.bank && layouts[sp.bank] ? sp.bank : options.banks[0].id} company={ctx.workspace.companyName} today={todayInTimeZone(ctx.workspace.timeZone)} canManage={canManage} />
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
