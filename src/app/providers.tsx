"use client";

import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";
import { NavigationProgress } from "@/components/shell/navigation-progress";
import { AutomationGuard, type GuardSettings } from "@/components/security/automation-guard";

export function Providers({ children, automation, nonce }: { children: React.ReactNode; automation: GuardSettings; nonce?: string }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange nonce={nonce}>
      <NavigationProgress />
      {children}
      <Toaster richColors closeButton position="top-right" toastOptions={{ className: "text-sm" }} />
      <AutomationGuard settings={automation} />
    </ThemeProvider>
  );
}
