"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, Plus } from "lucide-react";
import { apiFetch } from "@/lib/client/api";
import { botProtectionSchema } from "@/lib/admin/schemas";
import { BOT_CHECK_LABEL, BOT_CHECKS, ipAllowed, type BotCheck, type BotMode, type BotSettings } from "@/lib/security/agents";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Alert, FormField } from "@/components/ui/feedback";
import { Switch } from "@/components/ui/misc";
import { BannedNotice } from "@/components/security/banned-notice";
import { apiFieldErrors, errorMessage, zodFieldErrors, type FieldErrors } from "./form-errors";

const CHECK_HINT: Record<BotCheck, string> = {
  BROWSER: "Headless browsers, Selenium, Playwright, Puppeteer, and scripts such as curl or Python. Checked on every request, by the browser's name.",
  AI: "AI crawlers and agents: GPTBot, ChatGPT's agent, ClaudeBot, Claude's own browser, Perplexity, and agents that sign their requests.",
  PAGE: "Runs in the page: the WebDriver flag, variables automation drivers leave behind, and AI agents' elements (Claude in Chrome).",
  BOTID: "Vercel's own bot check on every save. Runs on Vercel only.",
  STRONG:
    "Catches tools that hide from the checks above: undetected-chromedriver, stealth plugins, and Claude in Chrome's hidden overlay. A caught browser is signed out and refused for 15 minutes. Some browser extensions, and typing in the browser's developer console, can trip it too: try Log only first.",
};
const MODE_LABEL: Record<BotMode, string> = { BLOCK: "Block", LOG: "Log only", OFF: "Off" };

export function BotProtectionForm({ initial, yourIp }: { initial: BotSettings; yourIp: string }) {
  const router = useRouter();
  const [form, setForm] = React.useState(initial);
  const [ips, setIps] = React.useState(initial.allowedIps.join("\n"));
  const [errors, setErrors] = React.useState<FieldErrors>({});
  const [saving, setSaving] = React.useState(false);
  const initialKey = JSON.stringify(initial);
  React.useEffect(() => {
    const v = JSON.parse(initialKey) as BotSettings;
    setForm(v);
    setIps(v.allowedIps.join("\n"));
  }, [initialKey]);

  const list = ips.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
  const youAllowed = Boolean(yourIp) && ipAllowed(yourIp, list);
  const setMode = (check: BotCheck, mode: BotMode) => setForm((f) => ({ ...f, modes: { ...f.modes, [check]: mode } }));
  const dirty = JSON.stringify({ ...form, allowedIps: list }) !== initialKey;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const parsed = botProtectionSchema.safeParse({ ...form, allowedIps: list });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      toast.error("Please fix the highlighted fields");
      return;
    }
    setSaving(true);
    try {
      await apiFetch("/api/admin/bot-protection", { method: "PUT", body: parsed.data });
      setErrors({});
      toast.success("Bot protection saved. It applies everywhere within 30 seconds.");
      router.refresh();
    } catch (err) {
      setErrors(apiFieldErrors(err));
      toast.error(errorMessage(err, "Could not save bot protection"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} noValidate className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Checks</CardTitle>
          <CardDescription>Block refuses the visitor. Log only lets them through and records them below, to try a check without risk. Off doesn't check.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/30 px-4 py-3">
            <div className="min-w-0">
              <label htmlFor="bot-enabled" className="text-sm font-semibold">
                Bot protection
              </label>
              <p className="mt-0.5 text-xs text-muted-foreground">Turns every check below on or off at once.</p>
            </div>
            <Switch id="bot-enabled" checked={form.enabled} onCheckedChange={(v) => setForm((f) => ({ ...f, enabled: v }))} className="mt-0.5" />
          </div>
          {BOT_CHECKS.map((check) => (
            <div key={check} className={`flex flex-wrap items-start justify-between gap-3 rounded-lg border px-4 py-3 ${form.enabled ? "" : "opacity-60"}`}>
              <div className="min-w-0 flex-1 basis-72">
                <label htmlFor={`mode-${check}`} className="text-sm font-medium">
                  {BOT_CHECK_LABEL[check]}
                </label>
                <p className="mt-0.5 text-xs text-muted-foreground">{CHECK_HINT[check]}</p>
              </div>
              <NativeSelect id={`mode-${check}`} value={form.modes[check]} disabled={!form.enabled} onChange={(e) => setMode(check, e.target.value as BotMode)} className="w-36">
                {(["BLOCK", "LOG", "OFF"] as const).map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m]}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ))}
          {form.enabled && form.modes.STRONG === "BLOCK" && !youAllowed && (
            <Alert variant="warning">
              <AlertTriangle className="inline h-4 w-4" aria-hidden /> Before blocking with the strong check, add your own IP address below, so a mistaken catch can't lock you out of this page. Or try it on Log only first.
            </Alert>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Allowed IP addresses</CardTitle>
          <CardDescription>Visitors from these addresses are never checked: your office, or your own testing tools. One per line; a range such as 203.0.113.0/24 also works.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <FormField label="Addresses" htmlFor="bot-ips" error={errors.allowedIps}>
            <Textarea id="bot-ips" rows={4} value={ips} onChange={(e) => setIps(e.target.value)} placeholder={"203.0.113.7\n198.51.100.0/24"} className="font-mono text-sm" spellCheck={false} />
          </FormField>
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <span>
              Your address now: <span className="font-mono text-foreground">{yourIp || "unknown"}</span>
              {youAllowed && " · allowed"}
            </span>
            {yourIp && !youAllowed && (
              <Button type="button" variant="outline" size="sm" onClick={() => setIps((v) => (v.trim() ? `${v.trim()}\n${yourIp}` : yourIp))}>
                <Plus /> Add my address
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">Home and mobile connections often change address; an office's fixed address is the safest to add.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Block screen</CardTitle>
          <CardDescription>What a blocked visitor sees. It never says which check caught them.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <div className="space-y-4">
            <FormField label="Title" htmlFor="bot-title" required error={errors.bannedTitle}>
              <Input id="bot-title" value={form.bannedTitle} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, bannedTitle: e.target.value }))} />
            </FormField>
            <FormField label="Message" htmlFor="bot-message" required error={errors.bannedMessage}>
              <Textarea id="bot-message" rows={3} value={form.bannedMessage} maxLength={200} onChange={(e) => setForm((f) => ({ ...f, bannedMessage: e.target.value }))} />
            </FormField>
          </div>
          <div className="flex items-center justify-center rounded-xl border bg-muted/30 p-4">
            <BannedNotice title={form.bannedTitle || " "} message={form.bannedMessage || " "} />
          </div>
        </CardContent>
        <CardFooter className="justify-end gap-2 border-t pt-4">
          {dirty && <span className="mr-auto text-sm text-muted-foreground">Unsaved changes</span>}
          <Button type="submit" disabled={saving || !dirty}>
            {saving ? "Saving…" : "Save bot protection"}
          </Button>
        </CardFooter>
      </Card>
    </form>
  );
}
