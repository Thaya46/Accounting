"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, FileUp, Loader2, UserX } from "lucide-react";
import { apiFetch } from "@/lib/client/api";
import { restoreWorkspaceSchema } from "@/lib/admin/schemas";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Alert, FormField } from "@/components/ui/feedback";
import { apiFieldErrors, errorMessage, zodFieldErrors, type FieldErrors } from "./form-errors";

type Summary = {
  fileName: string;
  source: { workspaceId: string; code: string; name: string; companyName: string };
  createdAt: string;
  createdBy: { name: string; email: string | null };
  counts: { label: string; count: number }[];
  records: number;
  people: { email: string; name: string; found: boolean }[];
};
type Result = { workspaceId: string; records: number; unmatched: string[] };

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function RestoreWorkspace({ timeZone }: { timeZone: string }) {
  const [file, setFile] = React.useState<File | null>(null);
  const [progress, setProgress] = React.useState<string | null>(null);
  const [upload, setUpload] = React.useState<{ id: string; summary: Summary } | null>(null);
  const [name, setName] = React.useState("");
  const [code, setCode] = React.useState("");
  const [errors, setErrors] = React.useState<FieldErrors>({});
  const [result, setResult] = React.useState<Result | null>(null);

  async function send(f: File) {
    setFile(f);
    setUpload(null);
    setResult(null);
    try {
      setProgress("Starting the upload…");
      const start = await apiFetch<{ id: string; partSize: number }>("/api/admin/restore", { method: "POST", body: { fileName: f.name, size: f.size } });
      for (let offset = 0; offset < f.size; offset += start.partSize) {
        setProgress(`Uploading ${mb(Math.min(f.size, offset + start.partSize))} of ${mb(f.size)}…`);
        const res = await fetch(`/api/admin/restore/${start.id}?offset=${offset}`, { method: "PUT", body: f.slice(offset, offset + start.partSize), credentials: "same-origin", headers: { "content-type": "application/octet-stream" } });
        if (!res.ok) {
          const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw Error(err?.error?.message ?? `Upload failed (${res.status})`);
        }
      }
      setProgress("Checking the file…");
      const summary = await apiFetch<Summary>(`/api/admin/restore/${start.id}`);
      setUpload({ id: start.id, summary });
      setName(`${summary.source.name} (restored)`.slice(0, 120));
      setCode((summary.source.code.slice(0, 8) + "R").replace(/[^A-Z0-9]/g, "").slice(0, 10));
    } catch (e) {
      toast.error(errorMessage(e, "Could not read the backup"));
      setFile(null);
    } finally {
      setProgress(null);
    }
  }

  async function restore(e: React.FormEvent) {
    e.preventDefault();
    if (!upload) return;
    const parsed = restoreWorkspaceSchema.safeParse({ name, code });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setProgress("Restoring… this can take a few minutes for a large workspace.");
    try {
      const r = await apiFetch<Result>(`/api/admin/restore/${upload.id}`, { method: "POST", body: parsed.data });
      setResult(r);
      setUpload(null);
      toast.success("Workspace restored");
    } catch (err) {
      setErrors(apiFieldErrors(err));
      toast.error(errorMessage(err, "Could not restore the backup"));
    } finally {
      setProgress(null);
    }
  }

  if (result) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-success" /> Restored
          </CardTitle>
          <CardDescription>{result.records.toLocaleString("en-IN")} records are in the new workspace.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {result.unmatched.length > 0 && (
            <Alert variant="warning">
              These people aren&apos;t on this platform, so they aren&apos;t members and their entries are now in your name (their names stay on the entries): {result.unmatched.join(", ")}.
            </Alert>
          )}
          <Button asChild>
            <Link href={`/admin/workspaces/${result.workspaceId}`}>Open the restored workspace</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>1. Choose the backup file</CardTitle>
          <CardDescription>A .bizacc file downloaded from a workspace&apos;s Settings → Backup, or from its page here. It must have been made on this BIZACC site.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Button asChild variant="outline" disabled={progress !== null}>
            <label className="cursor-pointer">
              <FileUp /> {file ? "Choose another file" : "Choose file"}
              <input type="file" accept=".bizacc" className="sr-only" disabled={progress !== null} onChange={(e) => e.target.files?.[0] && send(e.target.files[0])} />
            </label>
          </Button>
          {file && <span className="text-sm text-muted-foreground">{file.name} · {mb(file.size)}</span>}
          {progress && (
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {progress}
            </span>
          )}
        </CardContent>
      </Card>

      {upload && (
        <form onSubmit={restore} noValidate>
          <Card>
            <CardHeader>
              <CardTitle>2. Check it and restore</CardTitle>
              <CardDescription>
                Backup of <span className="font-medium text-foreground">{upload.summary.source.name}</span> ({upload.summary.source.code}, {upload.summary.source.companyName}), made{" "}
                {new Date(upload.summary.createdAt).toLocaleString("en-IN", { timeZone, dateStyle: "medium", timeStyle: "short" })} by {upload.summary.createdBy.name}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="grid gap-2 sm:grid-cols-4">
                {upload.summary.counts.map((c) => (
                  <div key={c.label} className="rounded-lg border px-3 py-2">
                    <div className="text-lg font-semibold tabular">{c.count.toLocaleString("en-IN")}</div>
                    <div className="text-xs text-muted-foreground">{c.label}</div>
                  </div>
                ))}
              </div>
              {upload.summary.people.some((p) => !p.found) && (
                <Alert variant="warning">
                  <UserX className="inline h-4 w-4" aria-hidden /> Not on this platform, so they won&apos;t be members and their entries will be put in your name (their names stay on
                  the entries): {upload.summary.people.filter((p) => !p.found).map((p) => p.email).join(", ")}.
                </Alert>
              )}
              <p className="text-sm text-muted-foreground">
                It becomes a new workspace: the original, if it still exists, isn&apos;t touched. People found by email get their old roles back.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="New workspace name" htmlFor="rs-name" required error={errors.name}>
                  <Input id="rs-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
                </FormField>
                <FormField label="New workspace code" htmlFor="rs-code" required error={errors.code} hint="2–10 capital letters or digits, not used by another workspace.">
                  <Input id="rs-code" value={code} maxLength={10} className="font-mono uppercase" onChange={(e) => setCode(e.target.value.toUpperCase())} />
                </FormField>
              </div>
            </CardContent>
            <CardFooter className="justify-end border-t pt-4">
              <Button type="submit" disabled={progress !== null}>
                {progress ? <Loader2 className="animate-spin" /> : null} Restore as a new workspace
              </Button>
            </CardFooter>
          </Card>
        </form>
      )}
    </div>
  );
}
