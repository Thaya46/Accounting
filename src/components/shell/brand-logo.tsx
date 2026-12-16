import { cn } from "@/lib/utils";

/*
 * The BIZACC logo, redrawn as a vector from the supplied artwork so it stays sharp
 * at any size. Colours come from --logo-ink and --logo-accent in globals.css: the
 * original blue and slate on light surfaces, white and pale slate on dark ones.
 */
const LETTER_B =
  "M74 223H222A117 108 0 0 1 339 331C339 359 328 383 308 401C339 422 357 457 357 493A134 120 0 0 1 223 613H74A10 10 0 0 1 64 603V233A10 10 0 0 1 74 223ZM165 312V365H215A26 26.5 0 0 0 215 312ZM165 452V524H216A36 36 0 0 0 216 452Z";
const LETTER_I =
  "M387 339H476A10 10 0 0 1 486 349V603A10 10 0 0 1 476 613H387A10 10 0 0 1 377 603V349A10 10 0 0 1 387 339Z";
const SPEECH_BUBBLE =
  "M388 87H459A50 50 0 0 1 509 137V184A50 50 0 0 1 459 234H436L377 288L390 234H388A50 50 0 0 1 338 184V137A50 50 0 0 1 388 87Z";
const LETTERS_ZA =
  "M518 223H801A9 9 0 0 1 810 232V304Q810 309 806.5 313L633 523H790A10 10 0 0 1 800 533V603A10 10 0 0 1 790 613H519A10 10 0 0 1 509 603V525Q509 521 512 517L679 312H518A9 9 0 0 1 509 303V232A9 9 0 0 1 518 223ZM941 223H1059Q1069 223 1072.5 232L1194 600Q1197 613 1185 613H1099Q1090 613 1087 605L1064 532H936L913 605Q910 613 902 613H815Q803 613 806.5 600L928 232Q931 223 941 223ZM1000 311L960 449H1040Z";
const LETTER_C =
  "M1503.4 272Q1515 280 1508.5 286L1450 342Q1445 348 1436.7 343A98.5 108 0 1 0 1440 487Q1450 482 1455 488L1512 543Q1519 550 1512.4 558A202 202.5 0 1 1 1503.4 272Z";

/** The full wordmark. Set its height; the width follows. */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="64 87 1814 535" role="img" aria-label="BIZACC" className={cn("block h-8 w-auto shrink-0", className)}>
      <g fill="var(--logo-ink)" fillRule="evenodd">
        <path d={LETTER_B} />
        <path d={LETTERS_ZA} />
        <path d={LETTER_C} />
        <path d={LETTER_C} transform="translate(360)" />
      </g>
      <path d={LETTER_I + SPEECH_BUBBLE} fill="var(--logo-accent)" />
    </svg>
  );
}

/** The first two letters, for places too narrow for the wordmark. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="64 87 445 526" role="img" aria-label="BIZACC" className={cn("block h-9 w-auto shrink-0", className)}>
      <path d={LETTER_B} fill="var(--logo-ink)" fillRule="evenodd" />
      <path d={LETTER_I + SPEECH_BUBBLE} fill="var(--logo-accent)" />
    </svg>
  );
}
