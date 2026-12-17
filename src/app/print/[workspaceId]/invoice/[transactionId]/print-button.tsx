"use client";

import { Printer } from "lucide-react";

export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#0151ac] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[#014391] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0151ac]"
    >
      <Printer className="size-4" aria-hidden /> Print or save as PDF
    </button>
  );
}
