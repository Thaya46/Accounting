"use client";

import * as React from "react";

/** Opens the print dialog once the receipt has loaded (when opened from the counter). */
export function AutoPrint() {
  React.useEffect(() => {
    const t = setTimeout(() => window.print(), 300);
    return () => clearTimeout(t);
  }, []);
  return null;
}
