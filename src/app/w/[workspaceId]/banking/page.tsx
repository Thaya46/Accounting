import Link from "next/link";
import { FileUp, Landmark } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { statementAccounts, statementList } from "@/lib/accounting/bank-statements";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { uploadStatementAction } from "./actions";

export const metadata = { title: "Bank statements" };

export default async function BankStatements({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ saved?: string }> }) {
  const { workspaceId: ws } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const [accounts, statements] = await Promise.all([statementAccounts(ws), statementList(ws)]);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  return (
    <>
      <PageHeader title="Bank statements" description="Upload your bank's statement to match each line with the books, make entries for charges, interest and transfers you haven't recorded, and reconcile." />
      {sp.saved && (
        <Alert variant="success" className="mb-4">
          {sp.saved}
        </Alert>
      )}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Uploaded statements</CardTitle>
            <CardDescription>Rows already uploaded in an earlier statement are skipped, so overlapping periods are fine.</CardDescription>
          </CardHeader>
          {statements.length ? (
            <div className="overflow-x-auto">
              <Table className="min-w-[640px]">
                <THead>
                  <TR>
                    <TH className="pl-6">Account</TH>
                    <TH>Period</TH>
                    <TH className="text-right">Closing balance</TH>
                    <TH className="pr-6">Lines</TH>
                  </TR>
                </THead>
                <TBody>
                  {statements.map((s) => (
                    <TR key={s.id}>
                      <TD className="pl-6">
                        <Link href={`/w/${ws}/banking/${s.id}`} className="font-medium text-primary hover:underline">
                          {s.bank}
                        </Link>
                        <span className="block max-w-56 truncate text-xs text-muted-foreground" title={s.fileName}>
                          {s.fileName} · {s.createdByName}
                        </span>
                      </TD>
                      <TD className="text-sm whitespace-nowrap">
                        {formatDate(s.fromDate)} – {formatDate(s.toDate)}
                      </TD>
                      <TD className="text-right tabular">{s.closingBalance ? money(s.closingBalance) : "—"}</TD>
                      <TD className="pr-6">
                        <div className="flex flex-wrap gap-1">
                          <Badge variant="success">{s.matched} matched</Badge>
                          {s.unmatched > 0 && <Badge variant="warning">{s.unmatched} to do</Badge>}
                          {s.ignored > 0 && <Badge variant="muted">{s.ignored} ignored</Badge>}
                        </div>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          ) : (
            <CardContent>
              <EmptyState icon={Landmark} title="No statements yet" description="Download a statement from your net banking as Excel or CSV and upload it here." />
            </CardContent>
          )}
        </Card>
        <Card className="min-w-0 self-start">
          <CardHeader>
            <CardTitle>Upload a statement</CardTitle>
            <CardDescription>In net banking, download the account statement as Excel (.xlsx or .xls) or CSV.</CardDescription>
          </CardHeader>
          <CardContent>
            {accounts.length ? (
              <ActionForm action={uploadStatementAction.bind(null, ws)} className="space-y-4">
                <FormField label="Account" htmlFor="s-account" required>
                  <NativeSelect id="s-account" name="accountId" required defaultValue={accounts.length === 1 ? accounts[0].id : ""}>
                    {accounts.length > 1 && <option value="">Choose the account…</option>}
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <label className="block space-y-1.5 text-sm font-medium">
                  <span>Statement file (Excel or CSV)</span>
                  <input
                    type="file"
                    name="file"
                    accept=".csv,text/csv,.txt,.xlsx,.xls"
                    required
                    className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-muted"
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  It needs a date column, a narration or description, and debit and credit columns (or an amount with Dr/Cr). Dates are read as day-month-year. Statements from HDFC, SBI, ICICI, Axis, Kotak and most other banks work as they are.
                </p>
                <SubmitButton>
                  <FileUp /> Upload and match
                </SubmitButton>
              </ActionForm>
            ) : (
              <Alert variant="info">Add a bank account in the chart of accounts first.</Alert>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
