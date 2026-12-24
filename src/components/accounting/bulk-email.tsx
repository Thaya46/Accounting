"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Mail, TriangleAlert } from "lucide-react";
import type { ActionResult } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type EmailItem = { id: string; name: string; email: string; /** When it was last sent, in words. */ sent: string | null; /** Why it can't be sent yet. */ problem?: string | null };
type Status = { state: "sending" | "ok" | "failed"; message?: string };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Emails several people their own document, one after the other, showing how each went. The page can be left at any time: what was sent stays sent. */
export function BulkEmail({ items, send, one, many }: { items: EmailItem[]; send: (id: string, to: string) => Promise<ActionResult>; one: string; many: string }) {
  const router = useRouter();
  const [emails, setEmails] = React.useState<Record<string, string>>({});
  const [chosen, setChosen] = React.useState<Set<string>>(() => new Set(items.filter((i) => i.email && !i.sent && !i.problem).map((i) => i.id)));
  const [status, setStatus] = React.useState<Record<string, Status>>({});
  const [busy, setBusy] = React.useState(false);
  const gone = React.useRef(false);
  React.useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  const to = (i: EmailItem) => (emails[i.id] ?? i.email).trim();
  const picked = items.filter((i) => chosen.has(i.id) && !i.problem);
  const bad = picked.filter((i) => !EMAIL.test(to(i)));

  async function sendAll() {
    setBusy(true);
    setStatus({});
    for (const i of picked) {
      if (gone.current) return;
      setStatus((s) => ({ ...s, [i.id]: { state: "sending" } }));
      const r = await send(i.id, to(i)).catch(() => null);
      setStatus((s) => ({ ...s, [i.id]: { state: r?.ok ? "ok" : "failed", message: r?.message ?? "It couldn't be sent. Try again." } }));
      if (r?.ok) setChosen((c) => new Set([...c].filter((x) => x !== i.id)));
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <ul className="divide-y rounded-lg border text-sm">
        {items.map((i) => {
          const s = status[i.id];
          return (
            <li key={i.id} className="grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] sm:items-center">
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]"
                  checked={chosen.has(i.id) && !i.problem}
                  disabled={busy || Boolean(i.problem)}
                  onChange={(e) =>
                    setChosen((c) => {
                      const next = new Set(c);
                      if (e.target.checked) next.add(i.id);
                      else next.delete(i.id);
                      return next;
                    })
                  }
                />
                <span className="min-w-0">
                  <span className="font-medium">{i.name}</span>
                  {i.problem ? <span className="block text-xs text-warning">{i.problem}</span> : i.sent && !s && <span className="block text-xs text-muted-foreground">{i.sent}</span>}
                  {s && (
                    <span className={`flex items-center gap-1 text-xs ${s.state === "ok" ? "text-income" : s.state === "failed" ? "text-expense" : "text-muted-foreground"}`} role="status">
                      {s.state === "sending" ? <Loader2 className="size-3 animate-spin" /> : s.state === "ok" ? <Check className="size-3" /> : <TriangleAlert className="size-3 shrink-0" />}
                      {s.state === "sending" ? "Sending…" : s.message}
                    </span>
                  )}
                </span>
              </label>
              <Input
                type="email"
                aria-label={`${i.name}'s email`}
                placeholder="name@example.com"
                maxLength={160}
                autoComplete="off"
                value={emails[i.id] ?? i.email}
                disabled={busy || Boolean(i.problem)}
                aria-invalid={chosen.has(i.id) && !i.problem && Boolean(to(i)) && !EMAIL.test(to(i))}
                onChange={(e) => setEmails((m) => ({ ...m, [i.id]: e.target.value }))}
              />
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={sendAll} loading={busy} disabled={!picked.length || bad.length > 0}>
          <Mail /> {picked.length ? `Email ${picked.length} ${picked.length === 1 ? one : many}` : `Email ${many}`}
        </Button>
        {!busy && bad.length > 0 && <span className="text-sm text-muted-foreground">Check the email address of {bad.map((b) => b.name).join(", ")}, or untick them.</span>}
        {busy && <span className="text-sm text-muted-foreground">Keep this page open until they are all sent.</span>}
      </div>
    </div>
  );
}
