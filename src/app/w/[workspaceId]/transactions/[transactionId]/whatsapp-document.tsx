"use client";

import * as React from "react";
import { ExternalLink, Loader2, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, Textarea } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import { whatsappDocumentAction } from "./email-actions";

/**
 * Opens WhatsApp with a message to the party carrying a link to this invoice, note, receipt or payment
 * advice. Nothing is sent from here: the user checks the message and sends it from their own WhatsApp.
 */
export function WhatsAppDocument({ workspaceId, transactionId, label, party, phone }: { workspaceId: string; transactionId: string; label: string; party: string; phone: string | null }) {
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [made, setMade] = React.useState<{ link: string; to: string; opened: boolean } | null>(null);
  const name = label.toLowerCase();

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    // Opened now, while the click still counts, so a popup blocker lets it through; pointed at WhatsApp once the link is made.
    const tab = window.open("about:blank", "_blank");
    const r = await whatsappDocumentAction(workspaceId, transactionId, String(form.get("phone") ?? ""), String(form.get("note") ?? ""));
    setBusy(false);
    if (!r.ok) {
      tab?.close();
      setError(r.message);
      return;
    }
    if (tab) {
      tab.opener = null;
      tab.location.href = r.link;
    }
    setMade({ link: r.link, to: r.to, opened: Boolean(tab) });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setMade(null);
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <MessageCircle /> WhatsApp
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Share the ${name} with ${party} on WhatsApp`}
        description={`WhatsApp opens with a message and a link to view, print or save the ${name} as a PDF. Check it and send it from your WhatsApp. The link works for 90 days.`}
      >
        {made ? (
          <div className="space-y-4 text-sm">
            <Alert variant="success">
              {made.opened ? `WhatsApp opened in a new tab with the message to ${made.to}.` : `The message to ${made.to} is ready.`} Send it from there.
            </Alert>
            <p className="text-muted-foreground">
              Didn&apos;t open?{" "}
              <a href={made.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline">
                Open WhatsApp <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              </a>
            </p>
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <FormField label="Phone" htmlFor="wa-phone" required hint={phone ? "A 10-digit Indian mobile, or + and the country code." : `Saved on ${party}'s ledger for next time.`}>
              <Input id="wa-phone" name="phone" type="tel" required maxLength={24} defaultValue={phone ?? ""} autoComplete="off" placeholder="98765 43210" />
            </FormField>
            <FormField label="Message" htmlFor="wa-note" hint="Optional. Added above the link.">
              <Textarea id="wa-note" name="note" maxLength={500} rows={3} />
            </FormField>
            {error && <Alert variant="danger">{error}</Alert>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? <Loader2 className="animate-spin" /> : <MessageCircle />} Open WhatsApp
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
