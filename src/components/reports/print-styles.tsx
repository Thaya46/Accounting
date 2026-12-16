/**
 * Print styles, rendered only on report / ledger pages (so they are scoped to
 * them): hide the app shell chrome, drop page padding, and force the light
 * palette inside `.vl-report` so dark-mode users still print dark-on-white.
 */
const CSS = `
@media print {
  @page { margin: 12mm; }
  html, body { background: #fff !important; }
  body aside, body header { display: none !important; }
  body main { max-width: none !important; margin: 0 !important; padding: 0 !important; }
  .vl-report {
    --background: #ffffff; --foreground: #0b1b33; --card: #ffffff; --card-foreground: #0b1b33;
    --muted: #f1f5f9; --muted-foreground: #475569; --border: #cbd5e1; --primary: #173f9e;
    --income: #0b7d55; --income-soft: #dcf7ec; --expense: #c81a40; --expense-soft: #ffe6eb;
    --warning: #a85400; --warning-soft: #fff1d6; --info: #0b7285; --info-soft: #d9f5f8;
    --accent: #e4efff; --accent-foreground: #173f9e; --secondary: #e8eef7; --secondary-foreground: #1b2d4a;
    color: #0f172a;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .vl-report .overflow-x-auto, .vl-report .overflow-auto { overflow: visible !important; max-height: none !important; }
  .vl-report table { font-size: 10.5pt; }
  .vl-report tr, .vl-report .print-avoid-break { break-inside: avoid; }
  .vl-report a { color: inherit !important; text-decoration: none !important; }
}
`;

/** Rendered in place (not hoisted), so it disappears when the page unmounts. */
export function PrintStyles() {
  return <style>{CSS}</style>;
}
