"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Camera, FileText, ImageIcon, Loader2, Sparkles, Trash2, Upload } from "lucide-react";
import { apiFetch } from "@/lib/client/api";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { WaitingScan } from "@/lib/accounting/bill-scans";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState } from "@/components/ui/feedback";

const TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const MAX_BYTES = 4 * 1024 * 1024;
const LONGEST = 2400;

/** Phone photos are far bigger than reading them needs: made smaller here, turned the right way up. */
async function prepare(file: File): Promise<File> {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    if (file.size > MAX_BYTES) throw new Error("is over 4 MB. Save a smaller PDF, or take photos of its pages.");
    return file;
  }
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("isn't a photo this browser can open. Use a JPEG, PNG or PDF.");
  }
  const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
  if (scale === 1 && file.size <= MAX_BYTES / 2 && TYPES.includes(file.type)) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
  if (!blob || blob.size > MAX_BYTES) throw new Error("is too big even after making it smaller.");
  return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
}

/** Runs a few at a time. */
async function each<T>(list: T[], work: (item: T) => Promise<void>, atOnce = 2) {
  const queue = [...list];
  await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
  }));
}

export function ScanTray({ workspaceId, scans, ready, canEnter, currency }: { workspaceId: string; scans: WaitingScan[]; /** The AI service is set up. */ ready: boolean; canEnter: boolean; currency: string }) {
  const router = useRouter();
  const base = `/api/w/${workspaceId}/bill-scans`;
  const [auto, setAuto] = React.useState(true);
  const [adding, setAdding] = React.useState<{ done: number; of: number } | null>(null);
  const [reading, setReading] = React.useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = React.useState<string[]>([]);
  const [asking, setAsking] = React.useState<string | null>(null);
  const [over, setOver] = React.useState(false);
  const pick = React.useRef<HTMLInputElement>(null);
  const camera = React.useRef<HTMLInputElement>(null);
  const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

  const read = async (ids: string[]) => {
    setReading((s) => new Set([...s, ...ids]));
    await each(ids, async (id) => {
      try {
        await apiFetch(`${base}/${id}/read`, { method: "POST" });
      } catch (e) {
        setProblems((p) => [...new Set([...p, message(e)])]);
      }
      setReading((s) => new Set([...s].filter((x) => x !== id)));
      router.refresh();
    });
  };

  const add = async (files: File[]) => {
    if (!files.length || adding) return;
    setProblems([]);
    setAdding({ done: 0, of: files.length });
    const added: string[] = [];
    await each(files, async (file) => {
      try {
        const body = new FormData();
        body.set("file", await prepare(file));
        const res = await fetch(base, { method: "POST", body, credentials: "same-origin" });
        const data = (await res.json().catch(() => null)) as { scan?: { id: string }; error?: { message?: string } } | null;
        if (!res.ok || !data?.scan) throw new Error(data?.error?.message ?? `couldn't be added (${res.status}).`);
        added.push(data.scan.id);
      } catch (e) {
        setProblems((p) => [...p, `${file.name}: ${message(e)}`]);
      }
      setAdding((a) => a && { ...a, done: a.done + 1 });
    });
    setAdding(null);
    router.refresh();
    if (ready && auto) await read(added);
  };

  const remove = async (id: string) => {
    setAsking(null);
    try {
      await apiFetch(`${base}/${id}`, { method: "DELETE" });
    } catch (e) {
      setProblems([message(e)]);
    }
    router.refresh();
  };

  const chosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    void add(files);
  };
  const unread = scans.filter((s) => s.status !== "READ" && !reading.has(s.id));

  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="space-y-4 pt-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              void add([...e.dataTransfer.files]);
            }}
            className={cn("flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors", over && "border-primary bg-accent/50")}
          >
            <p className="font-medium">{adding ? `Adding ${adding.done + 1 > adding.of ? adding.of : adding.done + 1} of ${adding.of}…` : "Drop bills here"}</p>
            <p className="max-w-md text-sm text-muted-foreground">Photos or PDFs, one file for each bill. A bill with several pages should be one PDF.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" loading={Boolean(adding)} onClick={() => pick.current?.click()}>
                <Upload /> Choose files
              </Button>
              <Button type="button" variant="outline" disabled={Boolean(adding)} className="hidden pointer-coarse:inline-flex" onClick={() => camera.current?.click()}>
                <Camera /> Take a photo
              </Button>
            </div>
            <input ref={pick} type="file" multiple hidden accept="image/*,application/pdf" aria-label="Bills to add" onChange={chosen} />
            <input ref={camera} type="file" hidden accept="image/*" capture="environment" aria-label="Photo of a bill" onChange={chosen} />
          </div>
          {ready ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
              <span>
                Read them for me
                <span className="block text-xs text-muted-foreground">The file is sent to Anthropic, whose AI service (Claude) reads it. You check everything before it is saved.</span>
              </span>
            </label>
          ) : (
            <Alert variant="info" title="Bills aren't read automatically yet">
              That needs an Anthropic API key on the server, set by whoever runs this site. Until then, each file is shown beside the form while you type it in, and is attached to the bill when you save.
            </Alert>
          )}
          {problems.length > 0 && (
            <Alert variant="danger">
              <ul className="space-y-1">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Alert>
          )}
        </CardContent>
      </Card>

      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>{scans.length === 1 ? "1 bill to enter" : `${scans.length} bills to enter`}</CardTitle>
            <CardDescription>Oldest first.</CardDescription>
          </div>
          {ready && unread.length > 1 && (
            <Button type="button" size="sm" variant="outline" disabled={reading.size > 0} onClick={() => void read(unread.map((s) => s.id))}>
              <Sparkles /> Read all {unread.length}
            </Button>
          )}
        </CardHeader>
        {scans.length ? (
          <ul className="divide-y border-t">
            {scans.map((s) => {
              const busy = reading.has(s.id);
              const Icon = s.contentType === "application/pdf" ? FileText : ImageIcon;
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-6 py-4">
                  <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="truncate font-medium">{s.read?.supplier || s.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {s.read ? [s.read.number, s.read.date && formatDate(s.read.date), s.read.supplier && s.name].filter(Boolean).join(" · ") || "Little could be read" : `Added by ${s.createdByName}, ${formatDate(s.createdAt)}`}
                    </p>
                    {s.status === "FAILED" && !busy && <p className="mt-1 text-xs text-expense">{s.problem}</p>}
                  </div>
                  {s.read?.total && <p className="font-medium tabular">{formatMoney(s.read.total, currency, { decimals: true })}</p>}
                  {busy ? (
                    <Badge variant="muted" className="gap-1.5">
                      <Loader2 className="size-3 animate-spin" aria-hidden /> Reading…
                    </Badge>
                  ) : (
                    s.status === "READ" && <Badge variant="success">Read</Badge>
                  )}
                  <div className="flex items-center gap-2">
                    {asking === s.id ? (
                      <>
                        <span className="text-sm">Delete this file?</span>
                        <Button type="button" size="sm" variant="destructive" onClick={() => void remove(s.id)}>
                          Delete
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(null)}>
                          Keep
                        </Button>
                      </>
                    ) : (
                      <>
                        {ready && s.status !== "READ" && !busy && (
                          <Button type="button" size="sm" variant="outline" onClick={() => void read([s.id])}>
                            {s.status === "FAILED" ? "Try again" : "Read"}
                          </Button>
                        )}
                        {canEnter && !busy && (
                          <Button asChild size="sm">
                            <Link href={`/w/${workspaceId}/billing/scan/${s.id}`}>{s.status === "READ" ? "Check and save" : "Enter"}</Link>
                          </Button>
                        )}
                        <Button type="button" size="icon" variant="ghost" aria-label={`Delete ${s.name}`} disabled={busy} onClick={() => setAsking(s.id)}>
                          <Trash2 />
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState icon={FileText} title="No bills waiting" description="Add photos or PDFs above. Each one stays here until it is entered." />
        )}
      </Card>
    </div>
  );
}
