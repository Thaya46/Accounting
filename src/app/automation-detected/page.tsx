import { BannedNotice } from "@/components/security/banned-notice";
import { botSettings } from "@/lib/security/settings";

export const metadata = { title: "Banned", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Where a save flagged by the server-side bot check ends up. */
export default async function AutomationDetectedPage() {
  const s = await botSettings();
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <BannedNotice title={s.bannedTitle} message={s.bannedMessage} />
    </main>
  );
}
