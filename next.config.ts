import type { NextConfig } from "next";

const securityHeaders = [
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
