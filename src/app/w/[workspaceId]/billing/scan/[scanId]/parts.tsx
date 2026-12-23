"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Sparkles, UserPlus, ZoomIn, ZoomOut } from "lucide-react";
import { apiFetch } from "@/lib/client/api";
import { cn } from "@/lib/utils";
import type { NewSupplier } from "@/lib/accounting/bill-scans";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";

/** The bill itself, beside the form. */
export function BillFile({ url, name, pdf }: { url: string; name: string; pdf: boolean }) {
  const [zoom, setZoom] = React.useState(1);
  const [local, setLocal] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  // Most Android browsers can't show a PDF inside a page.
  const [inline, setInline] = React.useState(true);
  React.useEffect(() => setInline(navigator.pdfViewerEnabled !== false), []);
  // Our pages can't be framed, so the browser's PDF viewer gets the file itself, not its address.
  React.useEffect(() => {
    if (!pdf) return;
    let made = "";
    let gone = false;
    fetch(url, { credentials: "same-origin" })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const blob = await r.blob();
        if (gone) return;
        made = URL.createObjectURL(blob);
        setLocal(made);
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url, pdf]);
  return (
    <Card className="min-w-0 overflow-hidden xl:sticky xl:top-20">
      <div className="flex items-center gap-1 border-b px-4 py-2">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{name}</p>
        {!pdf && (
          <>
            <Button type="button" size="icon" variant="ghost" aria-label="Smaller" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z - 0.5))}>
              <ZoomOut />
            </Button>
            <Button type="button" size="icon" variant="ghost" aria-label="Bigger" disabled={zoom >= 4} onClick={() => setZoom((z) => Math.min(4, z + 0.5))}>
              <ZoomIn />
            </Button>
          </>
        )}
        <Button asChild size="icon" variant="ghost">
          <a href={url} target="_blank" rel="noreferrer" aria-label="Open the file in a new tab">
            <ExternalLink />
          </a>
        </Button>
      </div>
      {failed ? (
        <p className="p-6 text-sm text-muted-foreground">The file couldn&apos;t be shown here. Open it in a new tab.</p>
      ) : pdf && !inline ? (
        <div className="space-y-3 p-6 text-sm text-muted-foreground">
          <p>This browser can&apos;t show a PDF beside the form.</p>
          <Button asChild variant="outline">
            <a href={url} target="_blank" rel="noreferrer">
              <ExternalLink /> Open the PDF
            </a>
          </Button>
        </div>
      ) : pdf ? (
        local ? (
          <iframe src={local} title={name} className="h-[60dvh] w-full xl:h-[calc(100dvh-11rem)]" />
        ) : (
          <p className="p-6 text-sm text-muted-foreground">Opening the file…</p>
        )
      ) : (
        <div className="max-h-[60dvh] overflow-auto bg-muted/40 xl:max-h-[calc(100dvh-11rem)]">
          {/* A private file behind the user's session: next/image can't fetch it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={`The bill, ${name}`} style={{ width: `${zoom * 100}%` }} className={cn("block h-auto", zoom > 1 && "max-w-none")} onError={() => setFailed(true)} />
        </div>
      )}
    </Card>
  );
}

/** Reads the bill, or reads it again. */
export function ReadButton({ url, again }: { url: string; again: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState("");
  const run = async () => {
    setBusy(true);
    setProblem("");
    try {
      await apiFetch(url, { method: "POST" });
      router.refresh();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Something went wrong. Try again.");
    }
    setBusy(false);
  };
  return (
    <div className="space-y-2">
      <Button type="button" size="sm" variant="outline" loading={busy} onClick={() => void run()}>
        <Sparkles /> {busy ? "Reading…" : again ? "Read it again" : "Read this bill for me"}
      </Button>
      {!again && <p className="text-xs text-muted-foreground">The file is sent to Anthropic, whose AI service (Claude) reads it.</p>}
      {problem && <p className="text-sm text-expense">{problem}</p>}
    </div>
  );
}

/** A supplier that has no ledger yet, from what the bill says. */
export function AddSupplier({ workspaceId, supplier, allowed }: { workspaceId: string; supplier: NewSupplier; allowed: boolean }) {
  const router = useRouter();
  const [name, setName] = React.useState(supplier.name);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState("");
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      const { code, gstin, pan, state, address, phone, email } = supplier;
      await apiFetch(`/api/w/${workspaceId}/accounts`, { body: { code, name, type: "LIABILITY", subtype: "PAYABLE", gstin, pan, state, address, phone, email } });
      router.refresh();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Something went wrong. Try again.");
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{supplier.name} isn&apos;t in your ledgers</CardTitle>
        <CardDescription>
          {[supplier.gstin && `GSTIN ${supplier.gstin}`, !supplier.gstin && supplier.pan && `PAN ${supplier.pan}`, supplier.phone].filter(Boolean).join(" · ") || "No GSTIN was found on the bill."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {allowed ? (
          <form onSubmit={add} className="flex flex-wrap items-end gap-3">
            <FormField label="Supplier's name" htmlFor="ns-name" required className="min-w-56 flex-1">
              <Input id="ns-name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
            </FormField>
            <Button type="submit" loading={busy}>
              <UserPlus /> Add as a supplier
            </Button>
            <p className="basis-full text-xs text-muted-foreground">The GSTIN, address and phone on the bill go with it. Or choose an existing supplier in the form.</p>
            {problem && (
              <Alert variant="danger" className="basis-full">
                {problem}
              </Alert>
            )}
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">Choose an existing supplier in the form, or ask someone who manages ledgers to add this one.</p>
        )}
      </CardContent>
    </Card>
  );
}
