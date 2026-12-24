"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Camera, FileText, Plus, Send, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client/api";
import { uploadFile } from "@/lib/client/files";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/overlay";
import { deleteClaimAction, saveClaimAction, sendClaimAction } from "../actions";

type Line = { date: string; description: string; categoryId: string; amount: string };
type Receipt = { id: string; name: string; contentType: string };
type Row = Line & { key: number };

const words = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
const blank = (l: Line) => !l.description.trim() && !l.amount.trim();

/**
 * One screen for the whole claim. Bills chosen before the claim is first saved wait in the browser and go up
 * with it; on a saved claim they go up as they are chosen.
 */
export function ClaimEditor({ workspaceId, claim, categories, today, currency }: { workspaceId: string; claim: { id: string; title: string; lines: Line[]; receipts: Receipt[] } | null; categories: { id: string; name: string }[]; today: string; currency: string }) {
  const router = useRouter();
  const nextKey = React.useRef(claim?.lines.length ?? 1);
  const [title, setTitle] = React.useState(claim?.title ?? "");
  const [rows, setRows] = React.useState<Row[]>(() => (claim?.lines.length ? claim.lines : [{ date: today, description: "", categoryId: "", amount: "" }]).map((l, key) => ({ ...l, key })));
  const [files, setFiles] = React.useState<File[]>([]);
  const [busy, setBusy] = React.useState<"save" | "send" | "files" | "delete" | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<"delete" | "nobills" | null>(null);
  const pick = React.useRef<HTMLInputElement>(null);
  const camera = React.useRef<HTMLInputElement>(null);
  const change = (key: number, part: Partial<Line>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...part } : r)));
  const total = rows.reduce((s, r) => s + (/^\d+(\.\d{1,2})?$/.test(r.amount.trim()) ? Math.round(Number(r.amount) * 100) : 0), 0) / 100;
  const bills = (claim?.receipts.length ?? 0) + files.length;

  /** Adds files one after another, and says which could not be added. */
  const upload = async (id: string, list: File[]) => {
    const failed: string[] = [];
    for (const f of list) {
      try {
        await uploadFile(`/api/w/${workspaceId}/claims/${id}/receipts`, f);
      } catch (e) {
        failed.push(`${f.name}: ${words(e)}`);
      }
    }
    return failed;
  };

  const add = async (list: File[]) => {
    if (!list.length) return;
    setProblem(null);
    if (!claim) return setFiles((f) => [...f, ...list]);
    setBusy("files");
    const failed = await upload(claim.id, list);
    setBusy(null);
    if (failed.length) setProblem(failed.join(" "));
    router.refresh();
  };

  const save = async (send: boolean) => {
    setAsking(null);
    setProblem(null);
    setBusy(send ? "send" : "save");
    try {
      const lines = rows.filter((r) => rows.length === 1 || !blank(r)).map(({ date, description, categoryId, amount }) => ({ date, description, categoryId, amount: amount.trim().replace(/,/g, "") }));
      const saved = await saveClaimAction(workspaceId, claim?.id ?? null, { title, lines });
      if (!saved.ok || !saved.id) return setProblem(saved.message);
      const failed = await upload(saved.id, files);
      setFiles([]);
      const page = `/w/${workspaceId}/me/claims/${saved.id}`;
      if (failed.length) {
        // Saved, but not sent without the bills they meant to add.
        toast.error(`The claim is saved, but not every bill was added. ${failed.join(" ")}`, { duration: 12000 });
      } else if (send) {
        const sent = await sendClaimAction(workspaceId, saved.id);
        if (!sent.ok) toast.error(sent.message);
        else toast.success(sent.message);
      } else toast.success(saved.message);
      if (!claim) router.replace(page);
      router.refresh();
    } catch (e) {
      setProblem(words(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("delete");
    const gone = await deleteClaimAction(workspaceId, claim!.id);
    setBusy(null);
    setAsking(null);
    if (!gone.ok) return setProblem(gone.message);
    toast.success(gone.message);
    router.replace(`/w/${workspaceId}/me/claims`);
  };

  const removeFile = async (r: Receipt) => {
    try {
      await apiFetch(`/api/w/${workspaceId}/claims/${claim!.id}/receipts/${r.id}`, { method: "DELETE" });
    } catch (e) {
      setProblem(words(e));
    }
    router.refresh();
  };

  const chosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = [...(e.target.files ?? [])];
    e.target.value = "";
    void add(list);
  };

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        if (bills) void save(true);
        else setAsking("nobills");
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>What did you spend?</CardTitle>
          <CardDescription>Several expenses of one trip or purpose can go into one claim.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <FormField label="What is the claim for?" htmlFor="ec-title" required>
            <Input id="ec-title" value={title} onChange={(e) => setTitle(e.target.value)} required minLength={3} maxLength={120} placeholder="Client visit to Chennai" />
          </FormField>
          <ul className="space-y-4">
            {rows.map((r, i) => (
              <li key={r.key} className="grid grid-cols-2 gap-3 rounded-xl border p-4 lg:grid-cols-[10rem_minmax(0,1fr)_13rem_9rem_auto] lg:items-end">
                <FormField label="Date" htmlFor={`ec-date-${r.key}`} required>
                  <Input id={`ec-date-${r.key}`} type="date" max={today} required value={r.date} onChange={(e) => change(r.key, { date: e.target.value })} />
                </FormField>
                <FormField label={`Amount (${currency})`} htmlFor={`ec-amount-${r.key}`} required className="lg:order-4">
                  <Input id={`ec-amount-${r.key}`} inputMode="decimal" required className="text-right tabular" placeholder="0.00" value={r.amount} onChange={(e) => change(r.key, { amount: e.target.value })} />
                </FormField>
                <FormField label="What was it?" htmlFor={`ec-what-${r.key}`} required className="col-span-2 lg:order-2 lg:col-span-1">
                  <Input id={`ec-what-${r.key}`} required minLength={2} maxLength={200} placeholder="Train ticket" value={r.description} onChange={(e) => change(r.key, { description: e.target.value })} />
                </FormField>
                <FormField label="Kind of expense" htmlFor={`ec-kind-${r.key}`} className="col-span-2 lg:order-3 lg:col-span-1">
                  <NativeSelect id={`ec-kind-${r.key}`} value={r.categoryId} onChange={(e) => change(r.key, { categoryId: e.target.value })}>
                    <option value="">Not sure</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <Button type="button" variant="ghost" size="sm" disabled={rows.length === 1} onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))} aria-label={`Remove expense ${i + 1}`} className={cn("col-span-2 justify-self-start text-muted-foreground lg:order-5 lg:col-span-1", rows.length === 1 && "hidden lg:invisible lg:inline-flex")}>
                  <Trash2 /> <span className="lg:sr-only">Remove</span>
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button type="button" variant="outline" size="sm" disabled={rows.length >= 50} onClick={() => setRows((all) => [...all, { date: all.at(-1)?.date ?? today, description: "", categoryId: all.at(-1)?.categoryId ?? "", amount: "", key: nextKey.current++ }])}>
              <Plus /> Add another expense
            </Button>
            <p className="text-sm">
              Total <span className="ml-1 text-lg font-bold tabular">{formatMoney(total.toFixed(2), currency, { decimals: true })}</span>
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Bills</CardTitle>
          <CardDescription>A photo or PDF of each bill or ticket, up to 20.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {bills > 0 && (
            <ul className="divide-y rounded-xl border text-sm">
              {claim?.receipts.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <a href={`/api/w/${workspaceId}/claims/${claim.id}/receipts/${r.id}`} target="_blank" rel="noopener" className="min-w-0 flex-1 truncate text-primary hover:underline">
                    {r.name}
                  </a>
                  <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void removeFile(r)} aria-label={`Remove ${r.name}`}>
                    <Trash2 />
                  </Button>
                </li>
              ))}
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center gap-3 px-3 py-2">
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => setFiles((all) => all.filter((_, x) => x !== i))} aria-label={`Remove ${f.name}`}>
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="hidden pointer-coarse:inline-flex" loading={busy === "files"} disabled={Boolean(busy)} onClick={() => camera.current?.click()}>
              <Camera /> Take a photo
            </Button>
            <Button type="button" variant="outline" loading={busy === "files"} disabled={Boolean(busy)} onClick={() => pick.current?.click()}>
              <Upload /> Choose files
            </Button>
          </div>
          <input ref={pick} type="file" multiple hidden accept="image/*,application/pdf" aria-label="Bills to add" onChange={chosen} />
          <input ref={camera} type="file" hidden accept="image/*" capture="environment" aria-label="Photo of a bill" onChange={chosen} />
        </CardContent>
      </Card>

      {problem && <Alert variant="danger">{problem}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={busy === "send"} disabled={Boolean(busy)}>
          <Send /> Send the claim
        </Button>
        <Button
          type="button" variant="outline" loading={busy === "save"} disabled={Boolean(busy)}
          onClick={(e) => {
            if (e.currentTarget.form?.reportValidity()) void save(false);
          }}
        >
          Save for later
        </Button>
        {claim && (
          <Button type="button" variant="ghost" className="text-expense hover:text-expense sm:ml-auto" disabled={Boolean(busy)} onClick={() => setAsking("delete")}>
            Delete the claim
          </Button>
        )}
      </div>

      <Dialog open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent
          title={asking === "delete" ? "Delete this claim?" : "Send it without any bills?"}
          description={asking === "delete" ? "The expenses and the bills you added are removed for good." : "Claims without a bill are often sent back. Add a photo of each one if you have it."}
        >
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {asking === "delete" ? "Keep it" : "Go back"}
              </Button>
            </DialogClose>
            {asking === "delete" ? (
              <Button type="button" variant="destructive" loading={busy === "delete"} onClick={() => void remove()}>
                Delete it
              </Button>
            ) : (
              <Button type="button" onClick={() => void save(true)}>
                Send it anyway
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  );
}
