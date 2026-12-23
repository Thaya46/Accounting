import Link from "next/link";
import { prisma } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { Alert } from "@/components/ui/feedback";

/**
 * Tells the Super Admin that bot protection is off, since when and by whom, so
 * switching it off for a test isn't forgotten. Shows nothing while it is on.
 */
export async function BotProtectionOff({ timeZone, link = true }: { timeZone: string; link?: boolean }) {
  const settings = await prisma.platformSettings.findUnique({ where: { id: "platform" }, select: { botProtection: true } });
  if (!settings || settings.botProtection) return null;
  const switchedOff = await prisma.auditEvent.findFirst({
    where: { action: "BOT_PROTECTION_UPDATED", entityType: "PLATFORM_SETTINGS", after: { path: ["botProtection"], equals: false } },
    orderBy: { createdAt: "desc" },
    select: { actorName: true, createdAt: true },
  });
  return (
    <Alert variant="warning" title="Bot protection is switched off" className="mb-6">
      Automated browsers, scripts and AI agents can use BIZACC.
      {switchedOff && ` ${switchedOff.actorName} switched it off on ${formatDateTime(switchedOff.createdAt, timeZone)}.`}{" "}
      {link ? (
        <Link href="/admin/bot-protection" className="font-medium text-foreground underline underline-offset-2">
          Turn it back on
        </Link>
      ) : (
        "To let one tester through, leave it on and add their address under allowed addresses."
      )}
    </Alert>
  );
}
