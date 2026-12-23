"use client";

import * as React from "react";
import { toast } from "sonner";
import type { AttendanceMonth } from "@/lib/accounting/attendance";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { saveMarksAction } from "../attendance-actions";

type Row = AttendanceMonth["rows"][number];
type Day = AttendanceMonth["days"][number];
type Cell = { leaveTypeId: string | null; leave: number; absent: number };
const EMPTY: Cell = { leaveTypeId: null, leave: 0, absent: 0 };
const same = (a: Cell, b: Cell) => a.leave === b.leave && a.absent === b.absent && (a.leave === 0 || a.leaveTypeId === b.leaveTypeId);
const LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const trim = (n: number) => String(Math.round(n * 10) / 10);

/** The month's attendance: choose what to mark, then tap the days. Nothing is saved until Save. */
export function Sheet({ workspaceId, data }: { workspaceId: string; data: AttendanceMonth }) {
  const types = new Map(data.types.map((t) => [t.id, t]));
  const [brush, setBrush] = React.useState("ABSENT");
  const [half, setHalf] = React.useState(false);
  const [changes, setChanges] = React.useState<Record<string, Cell>>({});
  const [saving, start] = React.useTransition();
  const count = Object.keys(changes).length;

  // Leaving the page with unsaved marks asks first.
  React.useEffect(() => {
    if (!count) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [count]);

  const saved = (r: Row, d: string): Cell => r.marks[d] ?? EMPTY;
  const cell = (r: Row, d: string): Cell => changes[`${r.id} ${d}`] ?? saved(r, d);

  const mark = (r: Row, d: Day) => {
    const now = cell(r, d.date);
    const type = types.get(brush);
    if (d.off && type?.paid && !type.countOffs) {
      toast.info(`${formatDate(d.date)} is ${d.holiday ? `a holiday (${d.holiday})` : "a weekly off"}, so no leave is needed.`);
      return;
    }
    const size = half ? 0.5 : 1;
    let next: Cell = EMPTY;
    if (brush === "ABSENT") next = { absent: size, leave: half && now.leave === 0.5 ? 0.5 : 0, leaveTypeId: half && now.leave === 0.5 ? now.leaveTypeId : null };
    else if (type) next = { leaveTypeId: type.id, leave: size, absent: half && now.absent === 0.5 ? 0.5 : 0 };
    // Marking the same thing twice takes it off again.
    if (same(next, now)) next = EMPTY;
    setChanges((p) => {
      const key = `${r.id} ${d.date}`;
      const { [key]: _old, ...rest } = p;
      return same(next, saved(r, d.date)) ? rest : { ...rest, [key]: next };
    });
  };

  const save = () =>
    start(async () => {
      const list = Object.entries(changes).map(([key, c]) => {
        const [employeeId, date] = key.split(" ");
        return { employeeId, date, leaveTypeId: c.leave ? c.leaveTypeId : null, leave: String(c.leave) as "0" | "0.5" | "1", absent: String(c.absent) as "0" | "0.5" | "1" };
      });
      const r = await saveMarksAction(workspaceId, list);
      if (r?.ok) {
        setChanges({});
        toast.success(r.message);
      } else toast.error(r?.message ?? "Nothing was saved. Please try again.");
    });

  const short = (c: Cell) => [c.leave ? `${c.leave === 0.5 ? "½" : ""}${types.get(c.leaveTypeId!)?.code ?? "?"}` : "", c.absent ? `${c.absent === 0.5 ? "½" : ""}A` : ""].filter(Boolean).join(" ");
  const words = (c: Cell, d: Day) =>
    [c.leave ? `${c.leave === 0.5 ? "half a day of " : ""}${types.get(c.leaveTypeId!)?.name.toLowerCase() ?? "leave"}` : "", c.absent ? (c.absent === 0.5 ? "half a day absent" : "absent") : ""].filter(Boolean).join(" and ") || (d.holiday ? `holiday, ${d.holiday}` : d.off ? "weekly off" : "at work");

  const brushes = [{ key: "ABSENT", code: "A", label: "Absent" }, ...data.types.filter((t) => t.isActive).map((t) => ({ key: t.id, code: t.code, label: t.name })), { key: "PRESENT", code: "✓", label: "At work" }];

  return (
    <Card className="min-w-0 overflow-hidden">
      <div className="space-y-3 border-b p-4">
        <p className="text-sm text-muted-foreground">Everyone counts as at work unless marked. Choose what to mark, then tap the days. Tap again to take it off.</p>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="What to mark" className="flex flex-wrap gap-2">
            {brushes.map((b) => (
              <button
                key={b.key}
                type="button"
                aria-pressed={brush === b.key}
                onClick={() => setBrush(b.key)}
                className={cn("inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 text-sm transition-colors", brush === b.key ? "border-primary bg-primary/10 font-medium" : "bg-card hover:bg-muted")}
              >
                <span className="font-mono text-xs font-semibold">{b.code}</span> {b.label}
              </button>
            ))}
          </div>
          {brush !== "PRESENT" && (
            <label className="ml-1 inline-flex min-h-9 items-center gap-2 text-sm">
              <input type="checkbox" checked={half} onChange={(e) => setHalf(e.target.checked)} className="size-4 accent-[var(--primary)]" /> Half a day
            </label>
          )}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="sticky left-0 z-10 min-w-32 border-b border-r bg-card px-3 py-2 text-left font-medium sm:min-w-44 sm:pl-4">
                Employee
              </th>
              {data.days.map((d) => (
                <th key={d.date} scope="col" title={d.holiday ?? undefined} className={cn("w-9 min-w-9 border-b px-0 py-1.5 text-center font-medium", d.off && "bg-muted", d.date === data.today && "text-primary")}>
                  <span className="block text-[10px] uppercase">{LETTERS[weekday(d.date)]}</span>
                  <span className={cn("tabular", d.date === data.today && "font-bold")}>{Number(d.date.slice(8))}</span>
                </th>
              ))}
              <th scope="col" className="border-b border-l px-2 text-right font-medium">Worked</th>
              <th scope="col" className="border-b px-2 text-right font-medium">Paid leave</th>
              <th scope="col" className="whitespace-nowrap border-b px-2 pr-4 text-right font-medium">Without pay</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => {
              let leave = 0;
              let without = 0;
              let missed = 0;
              for (const d of data.days) {
                if (d.date < r.joined || (r.left && d.date > r.left)) continue;
                const c = cell(r, d.date);
                if (c.leave && types.get(c.leaveTypeId!)?.paid) leave += c.leave;
                else without += c.leave;
                without += c.absent;
                if (!d.off) missed += c.leave + c.absent;
              }
              return (
                <tr key={r.id}>
                  <th scope="row" className="sticky left-0 z-10 max-w-32 border-b border-r bg-card px-3 py-1.5 text-left font-medium sm:max-w-none sm:pl-4">
                    <span className="block truncate">{r.name}</span>
                    <span className="block text-xs font-normal text-muted-foreground">{r.code}</span>
                  </th>
                  {data.days.map((d) => {
                    const away = d.date < r.joined || (r.left !== null && d.date > r.left);
                    if (away) return <td key={d.date} className="border-b bg-muted/60" title={d.date < r.joined ? "Not joined yet" : "Has left"} />;
                    const c = cell(r, d.date);
                    const text = short(c);
                    const changed = changes[`${r.id} ${d.date}`] !== undefined;
                    const unpaid = c.absent > 0 || (c.leave > 0 && !types.get(c.leaveTypeId!)?.paid);
                    return (
                      <td key={d.date} className={cn("border-b p-0.5", d.off && "bg-muted")}>
                        <button
                          type="button"
                          onClick={() => mark(r, d)}
                          aria-label={`${r.name}, ${formatDate(d.date)}: ${words(c, d)}`}
                          title={`${formatDate(d.date)}: ${words(c, d)}${r.marks[d.date]?.note && !changed ? ` (${r.marks[d.date].note})` : ""}`}
                          className={cn(
                            "flex h-9 w-full min-w-8 items-center justify-center whitespace-pre-line rounded text-center text-[11px] font-semibold leading-tight hover:ring-1 hover:ring-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                            !text && "font-normal text-muted-foreground",
                            text && (unpaid ? "bg-expense/15 text-expense" : "bg-primary/15 text-primary"),
                            changed && "ring-2 ring-warning",
                          )}
                        >
                          {text ? text.replace(" ", "\n") : d.holiday ? "H" : d.off ? "" : "·"}
                        </button>
                      </td>
                    );
                  })}
                  <td className="border-b border-l px-2 text-right tabular">{trim(r.working - missed)}</td>
                  <td className="border-b px-2 text-right tabular">{leave ? trim(leave) : "–"}</td>
                  <td className={cn("border-b px-2 pr-4 text-right tabular", without > 0 && "font-semibold text-expense")}>{without ? trim(without) : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t p-4">
        <Button type="button" onClick={save} disabled={!count} loading={saving}>
          {count ? `Save ${count} ${count === 1 ? "day" : "days"}` : "Save"}
        </Button>
        {count > 0 && !saving && (
          <Button type="button" variant="ghost" onClick={() => setChanges({})}>
            Undo the changes
          </Button>
        )}
        <span className="text-xs text-muted-foreground">Shaded days are weekly offs; H is a holiday. Outlined days aren&apos;t saved yet.</span>
      </div>
    </Card>
  );
}
