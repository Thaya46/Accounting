import { BadgeCheck, ShieldCheck, Sparkles } from "lucide-react";

const FEATURES = [
  {
    icon: Sparkles,
    tone: "var(--tone-amber)",
    text: "Record income and expenses by voice or plain language — you review before anything is posted.",
  },
  {
    icon: BadgeCheck,
    tone: "var(--tone-teal)",
    text: "Double-entry ledger with an append-only audit trail, per-workspace isolation and canonical JSON exports.",
  },
  {
    icon: ShieldCheck,
    tone: "var(--tone-violet)",
    text: "Authenticator-app MFA, secure sessions, and invitations that never email a password.",
  },
];

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <aside className="surface-ink bg-hero relative hidden overflow-hidden p-12 [--muted-foreground:#dbe8ff] lg:flex lg:flex-col">
        <span aria-hidden className="pointer-events-none absolute -right-28 -top-28 h-96 w-96 rounded-full border-[52px] border-white/[0.06]" />
        <span aria-hidden className="pointer-events-none absolute -bottom-40 -left-24 h-[28rem] w-[28rem] rounded-full border-[60px] border-white/[0.05]" />
        <div className="relative flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white font-display text-lg font-extrabold text-[#1746b0] shadow-pop">V</div>
          <span className="font-display text-xl font-bold tracking-tight">VLedger AI</span>
        </div>
        <div className="relative my-auto max-w-lg space-y-10 py-12">
          <h2 className="text-4xl font-bold leading-[1.15]">Every entry balanced. Every entry traceable to the person who made it.</h2>
          <ul className="space-y-5 text-[15px] leading-relaxed text-muted-foreground">
            {FEATURES.map(({ icon: Icon, tone, text }) => (
              <li key={text} className="flex items-start gap-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#081733]/55 ring-1 ring-inset ring-white/15" style={{ color: tone }}>
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-muted-foreground">© {new Date().getFullYear()} VLedger AI</p>
      </aside>
      <main className="flex items-center justify-center px-4 py-10 sm:px-8">
        <div className="w-full max-w-[420px] rounded-3xl border border-border/80 bg-card p-6 shadow-card-hover sm:p-9">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand font-display text-lg font-extrabold text-white shadow-brand">V</div>
            <span className="font-display text-xl font-bold tracking-tight">VLedger AI</span>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
