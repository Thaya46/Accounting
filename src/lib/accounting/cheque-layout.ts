/** Cheque print positions. No database imports: the layout editor uses this in the browser. */

/** Positions in millimetres from the top-left corner of the leaf (CTS-2010, 203 × 93 mm). */
export type ChequeLayoutValues = {
  offsetX: number; offsetY: number;
  dateX: number; dateY: number; dateGap: number;
  payeeX: number; payeeY: number; payeeWidth: number;
  wordsX: number; wordsY: number; wordsWidth: number; words2X: number; words2Y: number;
  figuresX: number; figuresY: number;
  crossX: number; crossY: number;
  signX: number; signY: number;
};
export const DEFAULT_LAYOUT: ChequeLayoutValues = {
  offsetX: 0, offsetY: 0,
  dateX: 160, dateY: 9, dateGap: 5,
  payeeX: 20, payeeY: 22, payeeWidth: 150,
  wordsX: 32, wordsY: 30, wordsWidth: 140, words2X: 8, words2Y: 38,
  figuresX: 160, figuresY: 37,
  crossX: 8, crossY: 14,
  signX: 145, signY: 62,
};
export const LAYOUT_FIELDS = Object.keys(DEFAULT_LAYOUT) as (keyof ChequeLayoutValues)[];
