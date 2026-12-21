import { ShieldAlert } from "lucide-react";

export const metadata = { title: "Automation detected", robots: { index: false } };

/** Where a save flagged by the server-side bot check ends up. */
export default function AutomationDetectedPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-8 shadow-xl">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-expense/10 text-expense">
          <ShieldAlert className="h-6 w-6" aria-hidden />
        </div>
        <p className="text-xs font-semibold uppercase tracking-wide text-expense">Access blocked</p>
        <h1 className="mt-1 text-2xl font-semibold">Automation detected</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          BIZACC can only be used by a person in an ordinary browser. The last action came from an automated browser or AI agent, so it was refused and nothing was saved.
        </p>
        <p className="mt-3 text-sm text-muted-foreground">If you are a person using an ordinary browser, go back and try again.</p>
        <a href="/login" className="mt-5 inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">Back to BIZACC</a>
      </div>
    </main>
  );
}
