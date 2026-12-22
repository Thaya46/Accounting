"use client";

import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";
import { NavigationProgress } from "@/components/shell/navigation-progress";
import { AutomationGuard, type GuardSettings } from "@/components/security/automation-guard";

export function Providers({ children, automation }: { children: React.ReactNode; automation: GuardSettings }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <NavigationProgress />
      {children}
      <Toaster richColors closeButton position="top-right" toastOptions={{ className: "text-sm" }} />
      <AutomationGuard settings={automation} />
    </ThemeProvider>
  );
}
