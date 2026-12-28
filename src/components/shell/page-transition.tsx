"use client";

import { ContentSlot } from "./content-slot";

/**
 * Subtle fade/slide between pages. It is done in CSS (globals.css), which also turns it
 * off for users who prefer reduced motion: asking for that setting here would draw a
 * different page in the browser than on the server.
 */
export function PageTransition({ children }: { children: React.ReactNode }) {
  return (
    <div className="vl-page-in">
      <ContentSlot>{children}</ContentSlot>
    </div>
  );
}
