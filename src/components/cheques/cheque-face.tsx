import type { ChequeLayoutValues } from "@/lib/accounting/cheque-layout";

/** CTS-2010 leaf size in millimetres. */
export const LEAF = { width: 203.2, height: 93 };
const FONT = 3.9; // mm, about 11pt

export type ChequeFaceData = { date: string; payee: string; words: string; figures: string; accountPayee: boolean; company: string };

/**
 * What prints on a cheque leaf, placed in millimetres from its top-left corner. With `outline`
 * it also draws the leaf's edge and the date boxes, for a test print on plain paper.
 */
export function ChequeFace({ layout: l, data, outline = false }: { layout: ChequeLayoutValues; data: ChequeFaceData; outline?: boolean }) {
  const mm = (v: number) => `${v}mm`;
  const digits = data.date.length === 10 ? `${data.date.slice(8, 10)}${data.date.slice(5, 7)}${data.date.slice(0, 4)}` : "";
  const lineGap = Math.max(l.words2Y - l.wordsY, FONT);
  const wordsLeft = Math.min(l.wordsX, l.words2X);
  return (
    <div
      className="relative overflow-hidden bg-white font-sans text-black"
      style={{ width: mm(LEAF.width), height: mm(LEAF.height), outline: outline ? "0.3mm dashed #9ca3af" : undefined, outlineOffset: "-0.3mm" }}
    >
      <div className="absolute inset-0" style={{ transform: `translate(${mm(l.offsetX)}, ${mm(l.offsetY)})`, fontSize: mm(FONT), lineHeight: 1 }}>
        {data.accountPayee && (
          <div
            className="absolute text-center font-semibold tracking-wide"
            style={{ left: mm(l.crossX), top: mm(l.crossY), width: mm(34), padding: `${mm(1)} 0`, borderTop: "0.35mm solid #000", borderBottom: "0.35mm solid #000", transform: "rotate(-22deg)", transformOrigin: "left bottom", fontSize: mm(3) }}
          >
            A/C PAYEE
          </div>
        )}
        <div className="absolute flex" style={{ left: mm(l.dateX), top: mm(l.dateY) }}>
          {Array.from({ length: 8 }, (_, i) => (
            <span key={i} className="flex items-center justify-center font-semibold" style={{ width: mm(l.dateGap), height: mm(5), border: outline ? "0.2mm solid #9ca3af" : undefined, marginLeft: outline && i ? "-0.2mm" : undefined }}>
              {digits[i] ?? ""}
            </span>
          ))}
        </div>
        <div className="absolute truncate font-semibold" style={{ left: mm(l.payeeX), top: mm(l.payeeY), width: mm(l.payeeWidth) }}>
          {data.payee}
        </div>
        <div
          className="absolute"
          style={{ left: mm(wordsLeft), top: mm(l.wordsY - (lineGap - FONT) / 2), width: mm(l.wordsX + l.wordsWidth - wordsLeft), textIndent: mm(l.wordsX - wordsLeft), lineHeight: mm(lineGap) }}
        >
          {data.words}
        </div>
        <div className="absolute font-semibold whitespace-nowrap tabular-nums" style={{ left: mm(l.figuresX), top: mm(l.figuresY) }}>
          {data.figures}
        </div>
        <div className="absolute text-center" style={{ left: mm(l.signX), top: mm(l.signY), width: mm(52), fontSize: mm(2.8) }}>
          <p className="truncate font-semibold">For {data.company}</p>
          <p style={{ marginTop: mm(12) }}>Authorised Signatory</p>
        </div>
      </div>
    </div>
  );
}

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const chequeFigures = (amount: string) => `**${n2.format(Number(amount))}/-`;
