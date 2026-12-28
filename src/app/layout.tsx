import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { headers } from "next/headers";
import { botMode, clientIp, ipAllowed } from "@/lib/security/agents";
import { botSettings } from "@/lib/security/settings";
import { TRIPWIRE_SCRIPT } from "@/lib/security/tripwire";
import { Providers } from "./providers";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const display = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: { default: "BIZACC", template: "%s · BIZACC" },
  description: "Multi-workspace, AI-assisted double-entry accounting with full transaction attribution.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f6fb" },
    { media: "(prefers-color-scheme: dark)", color: "#060e1c" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The Super Admin's bot protection settings for the checks that run in the page.
  const [settings, h] = await Promise.all([botSettings(), headers()]);
  const nonce = h.get("x-nonce") ?? undefined;
  const allowed = ipAllowed(clientIp((name) => h.get(name)), settings.allowedIps);
  const automation = {
    page: allowed ? "OFF" : botMode(settings, "PAGE"),
    strong: allowed ? "OFF" : botMode(settings, "STRONG"),
    title: settings.bannedTitle,
    message: settings.bannedMessage,
  } as const;
  return (
    <html lang="en" suppressHydrationWarning className={`${inter.variable} ${display.variable} ${mono.variable}`}>
      {automation.strong !== "OFF" && (
        <head>
          {/* Must run before any other script: it watches for code pushed in by automation tools. */}
          <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: TRIPWIRE_SCRIPT }} />
        </head>
      )}
      <body className="min-h-dvh font-sans">
        <Providers automation={automation} nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
