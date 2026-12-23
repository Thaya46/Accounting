"use client";

import * as React from "react";
import { CircleStop, Pause, Play, SkipForward } from "lucide-react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";
import { formatDate } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/overlay";
import { recurringStatusAction, skipRecurringAction } from "../actions";

/** Pause, start again, skip the next date, or end a recurring invoice. */
export function StatusButtons({ workspaceId, id, status, nextDate }: { workspaceId: string; id: string; status: string; nextDate: string | null }) {
  const [busy, start] = React.useTransition();
  const [ask, setAsk] = React.useState<"end" | "skip" | null>(null);
  const run = (action: () => Promise<ActionResult>) =>
    start(async () => {
      const r = await action();
      setAsk(null);
      if (r?.ok) toast.success(r.message);
      else toast.error(r?.message ?? "Something went wrong. Try again.");
    });
  return (
    <div className="flex flex-wrap gap-2">
      {status === "ACTIVE" ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => run(() => recurringStatusAction(workspaceId, id, "PAUSED"))}>
          <Pause /> Pause
        </Button>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => run(() => recurringStatusAction(workspaceId, id, "ACTIVE"))}>
          <Play /> Start again
        </Button>
      )}
      {nextDate && (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setAsk("skip")}>
          <SkipForward /> Skip {formatDate(nextDate)}
        </Button>
      )}
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setAsk("end")}>
        <CircleStop /> End
      </Button>
      <Dialog open={ask !== null} onOpenChange={(o) => !o && setAsk(null)}>
        <DialogContent
          title={ask === "skip" && nextDate ? `Skip ${formatDate(nextDate)}?` : "End this recurring invoice?"}
          description={ask === "skip" ? "No invoice is made for that date, and it moves on to the next one. This can't be undone." : "No more invoices are made. The ones already made stay. This can't be undone."}
        >
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="button" loading={busy} onClick={() => run(() => (ask === "skip" && nextDate ? skipRecurringAction(workspaceId, id, nextDate) : recurringStatusAction(workspaceId, id, "ENDED")))}>
              {ask === "skip" ? "Skip it" : "End it"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
