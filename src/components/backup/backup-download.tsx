"use client";

import * as React from "react";
import { toast } from "sonner";
import { DatabaseBackup, Loader2 } from "lucide-react";
import { apiFetch } from "@/lib/client/api";
import { Button } from "@/components/ui/button";

type Prepared = { id: string; fileName: string; size: number; parts: number; records?: number };

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/**
 * Makes a backup on the server, then downloads it in parts and saves it as one file. Given `stored`, an
 * automatic backup already kept on the server, it only downloads that.
 */
export function BackupDownload({ base, label = "Download backup", variant = "default", stored }: { base: string; label?: string; variant?: "default" | "outline"; stored?: Prepared }) {
  const [status, setStatus] = React.useState<string | null>(null);

  async function run() {
    setStatus(stored ? "Downloading…" : "Preparing the backup…");
    try {
      const p = stored ?? (await apiFetch<Prepared>(base, { method: "POST" }));
      const partUrl = stored ? `${base}/auto/${p.id}` : `${base}/${p.id}`;
      const parts: ArrayBuffer[] = [];
      for (let i = 0; i < p.parts; i++) {
        setStatus(p.parts > 1 ? `Downloading part ${i + 1} of ${p.parts}…` : "Downloading…");
        const res = await fetch(`${partUrl}?part=${i}`, { credentials: "same-origin" });
        if (!res.ok) {
          const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw Error(err?.error?.message ?? `Download failed (${res.status})`);
        }
        parts.push(await res.arrayBuffer());
      }
      const blob = new Blob(parts, { type: "application/octet-stream" });
      if (blob.size !== p.size) throw Error("The download was incomplete. Try again.");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = p.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(`Backup saved: ${p.fileName} (${mb(p.size)}${p.records === undefined ? "" : `, ${p.records.toLocaleString("en-IN")} records`})`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not make the backup");
    } finally {
      setStatus(null);
    }
  }

  return (
    <Button type="button" variant={variant} onClick={run} disabled={status !== null}>
      {status ? <Loader2 className="animate-spin" /> : <DatabaseBackup />}
      {status ?? label}
    </Button>
  );
}
