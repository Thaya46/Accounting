import type { NextConfig } from "next";

const securityHeaders = [
  // Content-Security-Policy is set in src/middleware.ts, with a new nonce for each request.
  // Browsers ignore this one over plain http, so local use is unaffected.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Microphone is allowed for same-origin voice entry only.
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
];

const nextConfig: NextConfig = {
  // Lets a second local server build into its own folder (default .next).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  // Vercel BotID's browser script only exists on Vercel; elsewhere (npm start on a
  // local machine) it must stay off or every save would wait for it and fail.
  env: { NEXT_PUBLIC_BOTID: process.env.VERCEL === "1" ? "on" : "off" },
  serverExternalPackages: ["@prisma/client", "embedded-postgres"],
  // A month's GSTR-2B JSON can run to a few MB; Vercel's request limit is 4.5 MB.
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  // The Super Admin API reference reads docs/API.md at runtime; bundle it with
  // that page on serverless hosts such as Vercel.
  outputFileTracingIncludes: { "/admin/docs": ["./docs/API.md"] },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
