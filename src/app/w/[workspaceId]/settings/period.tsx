import { formatDate } from "@/lib/dates";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { savePeriodLock } from "./period-actions";

export function PeriodLock({ workspaceId, closedThrough, today }: { workspaceId: string; closedThrough: string; today: string }) {
  return (
    <Card className="mb-6">
      <CardHeader className="sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle>Accounting period lock</CardTitle>
          <CardDescription>Once a month or year is finished, close it so nothing can be posted or reversed up to that date. Clear the date to reopen all periods.</CardDescription>
        </div>
        <Badge variant={closedThrough ? "warning" : "success"} className="self-start">{closedThrough ? `Closed through ${formatDate(closedThrough)}` : "All periods open"}</Badge>
      </CardHeader>
      <CardContent>
        <ActionForm action={savePeriodLock.bind(null, workspaceId, closedThrough)} className="grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:items-end">
          <FormField label="Closed through" htmlFor="period-day">
            <Input id="period-day" type="date" max={today} name="day" defaultValue={closedThrough} />
          </FormField>
          <FormField label="Reason" htmlFor="period-reason" required>
            <Input id="period-reason" name="reason" maxLength={500} placeholder="e.g. October accounts finalised" required />
          </FormField>
          <SubmitButton>Save</SubmitButton>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
