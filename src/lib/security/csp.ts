/**
 * The Content-Security-Policy sent with every page. Scripts run only when they carry this request's
 * nonce (Next.js adds it to its own), so markup that slipped into a page can't run code or send data elsewhere.
 * Styles stay inline: charts, animations and print sheets set them on elements, which a nonce can't cover.
 */
export function contentSecurityPolicy(nonce: string, dev = false): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "media-src 'self' blob:",
    // The preview of a scanned PDF bill is a blob: page.
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    // Chrome shows that PDF through its viewer plugin, which this has to allow.
    "object-src 'self' blob:",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
