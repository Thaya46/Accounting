import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { requestMeta } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { getPlatformSettings } from "@/lib/admin/queries";
import { BOT_CHECK_LABEL, BOT_CHECKS, type BotCheck } from "@/lib/security/agents";
import { loadBotSettings } from "@/lib/security/settings";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { BotProtectionForm } from "@/components/admin/bot-protection-form";
import { BotProtectionOff } from "@/components/admin/bot-protection-off";

export const metadata = { title: "Bot protection" };

const DAY = 86_400_000;

export default async function BotProtectionPage({ searchParams }: { searchParams: Promise<{ check?: string; kind?: string }> }) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const check = (BOT_CHECKS as readonly string[]).includes(sp.check ?? "") ? (sp.check as BotCheck) : null;
  const kind = sp.kind === "blocked" || sp.kind === "logged" ? sp.kind : null;
  const since = new Date(Date.now() - 7 * DAY);
  const [settings, meta, platform, rows, totals] = await Promise.all([
    loadBotSettings(),
    requestMeta(),
    getPlatformSettings(),
    prisma.automationBlock.findMany({
      where: { lastAt: { gte: since }, ...(check ? { check } : {}), ...(kind ? { logOnly: kind === "logged" } : {}) },
      orderBy: { lastAt: "desc" },
      take: 200,
    }),
    prisma.automationBlock.groupBy({ by: ["check", "logOnly"], where: { lastAt: { gte: since } }, _sum: { count: true } }),
  ]);
  const yourIp = meta.ip === "local" ? "" : meta.ip;
  const total = (c: BotCheck, logOnly: boolean) => totals.filter((t) => t.check === c && t.logOnly === logOnly).reduce((s, t) => s + (t._sum.count ?? 0), 0);
  const link = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams(Object.entries({ check, kind, ...patch }).filter(([, v]) => v) as [string, string][]);
    return `/admin/bot-protection${q.size ? `?${q}` : ""}`;
  };

  return (
    <>
      <PageHeader
        title="Bot protection"
        description="Choose which bot and automation checks run, let your own addresses through, word the block screen, and see what was caught. Changes apply everywhere within 30 seconds."
      />
      <BotProtectionOff timeZone={platform.defaultTimeZone} link={false} />
      <div className="space-y-6">
        <BotProtectionForm initial={settings} yourIp={yourIp} />

        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Caught in the last 7 days</CardTitle>
            <CardDescription>Counted per address, check and hour; kept for 90 days. Use it to spot a real person blocked by mistake, then allow their address or set that check to log only.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {BOT_CHECKS.map((c) => (
                <Link key={c} href={link({ check: check === c ? null : c })} className={`rounded-lg border px-3 py-2 text-sm transition-colors hover:bg-muted ${check === c ? "border-primary bg-primary/5" : ""}`}>
                  <span className="block text-xs text-muted-foreground">{BOT_CHECK_LABEL[c]}</span>
                  <span className="font-semibold tabular">{total(c, false).toLocaleString("en-IN")}</span> <span className="text-xs text-muted-foreground">blocked</span>
                  {total(c, true) > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {total(c, true).toLocaleString("en-IN")} logged only
                    </span>
                  )}
                </Link>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 text-sm">
              {([
                [null, "All"],
                ["blocked", "Blocked"],
                ["logged", "Logged only"],
              ] as const).map(([k, label]) => (
                <Link key={label} href={link({ kind: k })} className={`rounded-full border px-3 py-1 ${kind === k ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`}>
                  {label}
                </Link>
              ))}
              {check && (
                <Link href={link({ check: null })} className="rounded-full border px-3 py-1 hover:bg-muted">
                  {BOT_CHECK_LABEL[check]} ✕
                </Link>
              )}
            </div>
          </CardContent>
          {rows.length === 0 ? (
            <EmptyState icon={ShieldAlert} title="Nothing caught" description="No visitor was blocked or logged by these checks in the last 7 days." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Last seen</TH>
                    <TH>Address</TH>
                    <TH>Check</TH>
                    <TH className="text-right">Times</TH>
                    <TH>Page and reason</TH>
                    <TH className="pr-6">Browser</TH>
                  </TR>
                </THead>
                <TBody>
                  {rows.map((r) => (
                    <TR key={r.id} className="align-top">
                      <TD className="whitespace-nowrap pl-6 text-sm">{formatDateTime(r.lastAt, platform.defaultTimeZone)}</TD>
                      <TD className="font-mono text-xs">
                        {r.ip}
                        {r.ip === yourIp && <span className="block font-sans text-xs text-warning">your address</span>}
                      </TD>
                      <TD>
                        <span className="block text-sm">{BOT_CHECK_LABEL[r.check as BotCheck] ?? r.check}</span>
                        <Badge variant={r.logOnly ? "muted" : "danger"} className="mt-1">
                          {r.logOnly ? "Logged only" : "Blocked"}
                        </Badge>
                      </TD>
                      <TD className="text-right tabular">{r.count.toLocaleString("en-IN")}</TD>
                      <TD className="max-w-xs text-sm">
                        <span className="block break-all font-mono text-xs">{r.path || "—"}</span>
                        <span className="text-muted-foreground">{r.reason}</span>
                      </TD>
                      <TD className="max-w-sm pr-6 text-xs text-muted-foreground">
                        <span className="line-clamp-2 break-all" title={r.userAgent}>
                          {r.userAgent || "none"}
                        </span>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
