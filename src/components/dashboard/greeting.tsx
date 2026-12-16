import { CalendarRange } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { greetingFor } from "@/lib/dashboard/format";

export function DashboardGreeting({
  name,
  workspaceName,
  roleName,
  fyLabel,
  fyRange,
  timeZone,
  scopeLabel,
}: {
  name: string;
  workspaceName: string;
  roleName: string;
  fyLabel: string;
  fyRange: string;
  timeZone: string;
  scopeLabel: string;
}) {
  const first = name.trim().split(/\s+/)[0] || name;
  return (
    <div className="surface-ink bg-hero relative mb-6 flex flex-col gap-4 overflow-hidden rounded-2xl px-5 py-6 shadow-card-hover [--muted-foreground:#dbe8ff] sm:flex-row sm:items-center sm:justify-between sm:px-8 sm:py-8">
      <span aria-hidden className="pointer-events-none absolute -bottom-24 right-24 h-56 w-56 rounded-full border-[28px] border-white/[0.06]" />
      <span aria-hidden className="pointer-events-none absolute -right-10 -top-16 h-44 w-44 rounded-full border-[22px] border-white/[0.07]" />
      <div className="relative min-w-0">
        <h1 className="text-2xl font-bold sm:text-[1.9rem]">
          {greetingFor(timeZone)}, {first}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {workspaceName} · {roleName} · {scopeLabel}
        </p>
      </div>
      <Badge variant="outline" className="relative h-9 gap-1.5 self-start rounded-xl bg-white/10 px-3 text-sm font-semibold ring-white/20 backdrop-blur-sm sm:self-auto" title={fyRange}>
        <CalendarRange className="h-4 w-4 text-muted-foreground" aria-hidden />
        {fyLabel}
        <span className="hidden font-normal text-muted-foreground md:inline">· {fyRange}</span>
      </Badge>
    </div>
  );
}
