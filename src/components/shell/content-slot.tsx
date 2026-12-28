"use client";

/**
 * Holds page content that can still be on its way when React starts up in the browser.
 *
 * Next.js 15 ships a React version that loses its place when an HTML element
 * (<main>, <div>) has to wait for its own direct child: it throws the page from the
 * server away and draws it again, which shows as a flicker (React error #418). A
 * component in between may wait without that. Not needed once Next.js ships React 19.3.
 */
export function ContentSlot({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
