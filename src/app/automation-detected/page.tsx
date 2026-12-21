import { BannedNotice } from "@/components/security/banned-notice";

export const metadata = { title: "Banned", robots: { index: false } };

/** Where a save flagged by the server-side bot check ends up. */
export default function AutomationDetectedPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <BannedNotice />
    </main>
  );
}
