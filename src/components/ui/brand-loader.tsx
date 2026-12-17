"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/*
 * The loading animation: "Bizacc" written in one pen stroke, then wiped away.
 * Timing and easing come from the supplied loading.svg (a 2-second loop), with
 * the word redrawn. Colours come from --loader-from and --loader-to.
 */

// One continuous stroke: lead-in from the left, the word, then an exit line.
const STROKE =
  "M-1138.62,78C-1138.62,78,-470,81,-440,80C-400,79,-362,62,-352,22C-342,-20,-334,-110,-330,-156C-329,-170,-310,-178,-285,-174C-240,-167,-226,-122,-252,-94C-269,-76,-300,-69,-330,-68C-280,-68,-214,-46,-212,4C-211,46,-268,64,-333,62C-358,61,-372,74,-360,84C-344,96,-272,95,-232,82C-214,76,-204,64,-197,58C-183.33,58,-157.5,36.5,-157.5,-17.5C-157.5,-34.4,-169,64.25,-142.67,64.25C-124,64,-118,6,-106,-4C-92,-14,-72,-2,-52,-9C-52,-9,-100,46,-108,57C-90,49,-66,64,-40,57C-22,52,-12,-8,11,-8C30.67,-8,33.33,0.5,33.33,0.5C33.33,0.5,31.92,-7.88,11.75,-7.88C-14.92,-7.88,-22.23,34.11,-17.33,46.5C-12,60,3.47,67.61,19.33,45C26,35.5,25.33,20,25.33,20C25.33,20,26.1,36.75,30.67,48C40,71,62,55,69.33,43.5C89.33,31.5,110,-6.75,135.67,-6.75C146.67,-6.75,155,2.25,155,2.25C155,2.25,145,-6.75,135.67,-6.75C103,-6.75,85.25,48.76,116.33,58.75C130,63,150,61,165,56C185,44,192,-6.75,217.67,-6.75C228.67,-6.75,237,2.25,237,2.25C237,2.25,227,-6.75,217.67,-6.75C185,-6.75,167.25,48.76,198.33,58.75C212,63,232,61,247,56C272,49,287,30,307,26C337,22,1052.17,22,1052.17,22";

// Share of the stroke's length (out of 100) taken by the word itself.
const WORD = { start: 17.72, length: 63.37 };

// The original file's keyframes, in hundredths of the stroke's length.
const DASH = {
  keyTimes: "0;0.004167;0.008333;0.0125;0.016667;0.020833;0.025;0.029167;0.033333;0.0375;0.045833;0.054167;0.0625;0.070833;0.075;0.083333;0.091667;0.108333;0.141667;0.154167;0.1625;0.170833;0.179167;0.1875;0.195833;0.204167;0.208333;0.216667;0.220833;0.225;0.233333;0.2375;0.241667;0.245833;0.25;0.283333;0.316667;0.35;0.375;0.408333;0.441667;0.470833;0.5;0.529167;0.558333;0.5875;0.616667;0.654167;0.683333;0.720833;0.75;0.754167;0.758333;0.7625;0.766667;0.770833;0.775;0.779167;0.783333;0.791667;0.795833;0.804167;0.8125;0.820833;0.825;0.833333;0.845833;0.858333;0.8875;0.895833;0.904167;0.9125;0.920833;0.929167;0.9375;0.945833;0.954167;0.9625;0.966667;0.970833;0.975;0.979167;0.983333;0.9875;0.991667;1",
  values: "0 100.001;0.07 99.931;0.25 99.751;0.57 99.431;1 99.001;1.55 98.451;2.2 97.801;2.97 97.031;3.82 96.181;4.78 95.221;6.96 93.041;9.46 90.541;12.26 87.741;15.32 84.681;16.94 83.061;20.31 79.691;23.86 76.141;31.3 68.701;46.65 53.351;52.19 47.811;55.73 44.271;59.09 40.911;62.24 37.761;65.16 34.841;67.8 32.201;70.12 29.881;71.15 28.851;72.94 27.061;73.68 26.321;74.33 25.671;75.28 24.721;75.57 24.431;75.75 24.251;75.79 24.211;75.71 24.291;74.56 25.441;73.56 26.441;72.72 27.281;72.18 27.821;71.6 28.401;71.17 28.831;70.93 29.071;70.8 29.201;70.79 29.211;70.9 29.101;71.13 28.871;71.49 28.511;72.12 27.881;72.76 27.241;73.75 26.251;74.67 25.331;74.74 25.261;74.67 25.331;74.47 25.531;74.14 25.861;73.69 26.311;73.11 26.891;72.43 27.571;71.63 28.371;69.74 30.261;68.64 31.361;66.19 33.811;63.42 36.581;60.38 39.621;58.76 41.241;55.36 44.641;49.93 50.071;44.22 55.781;30.52 69.481;26.69 73.311;22.97 77.031;19.39 80.611;15.98 84.021;12.81 87.191;9.9 90.101;7.28 92.721;5.01 94.991;3.1 96.901;2.32 97.681;1.63 98.371;1.05 98.951;0.6 99.401;0.27 99.731;0.07 99.931;0 100.001;0 100.001",
};
const OFFSET = {
  keyTimes: "0;0.004167;0.008333;0.0125;0.016667;0.020833;0.025;0.029167;0.033333;0.0375;0.045833;0.054167;0.0625;0.070833;0.075;0.083333;0.091667;0.108333;0.141667;0.154167;0.1625;0.170833;0.179167;0.1875;0.195833;0.204167;0.208333;0.216667;0.220833;0.225;0.233333;0.2375;0.241667;0.245833;0.25;0.283333;0.316667;0.35;0.375;0.408333;0.441667;0.470833;0.5;0.529167;0.558333;0.5875;0.616667;0.654167;0.683333;0.720833;0.75;0.754167;0.758333;0.7625;0.766667;0.770833;0.775;0.779167;0.783333;0.791667;0.795833;0.804167;0.8125;0.820833;0.825;0.833333;0.845833;0.858333;0.8875;0.895833;0.904167;0.9125;0.920833;0.929167;0.9375;0.945833;0.954167;0.9625;0.966667;0.970833;0.975;0.979167;0.983333;0.9875;0.991667;1",
  values: "0;0;-0.01;-0.02;-0.03;-0.05;-0.07;-0.09;-0.12;-0.15;-0.22;-0.31;-0.41;-0.52;-0.58;-0.71;-0.85;-1.17;-1.93;-2.26;-2.48;-2.72;-2.97;-3.22;-3.48;-3.75;-3.89;-4.17;-4.31;-4.45;-4.74;-4.89;-5.04;-5.19;-5.34;-6.6;-7.92;-9.27;-10.3;-11.67;-13.02;-14.16;-15.26;-16.29;-17.25;-18.12;-18.88;-19.68;-20.14;-20.51;-20.6;-20.67;-20.88;-21.22;-21.68;-22.27;-22.98;-23.79;-24.72;-26.87;-28.09;-30.79;-33.79;-37.07;-38.8;-42.42;-48.16;-54.16;-68.46;-72.44;-76.3;-80.01;-83.53;-86.81;-89.81;-92.51;-94.85;-96.81;-97.62;-98.33;-98.92;-99.38;-99.72;-99.93;-100;-100",
};
// The i's dot shows while the stroke under it is visible.
const DOT_TIMES = "0;0.1385;0.8435;1";

const VIEW = { x: -423, y: -200, width: 720, height: 315 };

export function BrandLoader({ className, label = "Loading" }: { className?: string; label?: string }) {
  const id = React.useId().replace(/[^a-zA-Z0-9]/g, "");
  const ink = `url(#loader-ink-${id})`;
  return (
    <div role="status" className={cn("w-full", className)}>
      <svg viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`} fill="none" aria-hidden className="block h-auto w-full overflow-visible">
        <defs>
          <linearGradient id={`loader-ink-${id}`} gradientUnits="userSpaceOnUse" x1="-380" x2="250" y1="0" y2="0">
            <stop offset="0" style={{ stopColor: "var(--loader-from)" }} />
            <stop offset="1" style={{ stopColor: "var(--loader-to)" }} />
          </linearGradient>
          {/* Fades the lead-in and exit lines in and out at the edges. */}
          <linearGradient id={`loader-fade-${id}`} gradientUnits="userSpaceOnUse" x1={VIEW.x} x2={VIEW.x + VIEW.width} y1="0" y2="0">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset="0.12" stopColor="#fff" />
            <stop offset="0.88" stopColor="#fff" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <mask id={`loader-mask-${id}`} maskUnits="userSpaceOnUse" {...VIEW}>
            <rect {...VIEW} fill={`url(#loader-fade-${id})`} />
          </mask>
        </defs>
        <g mask={`url(#loader-mask-${id})`} stroke={ink} strokeWidth="11" strokeLinecap="round" strokeLinejoin="round">
          <g className="motion-reduce:hidden">
            <path d={STROKE} pathLength={100} strokeDasharray="0 100.001" display="none">
              <animate attributeName="stroke-dasharray" dur="2s" repeatCount="indefinite" calcMode="linear" keyTimes={DASH.keyTimes} values={DASH.values} />
              <animate attributeName="stroke-dashoffset" dur="2s" repeatCount="indefinite" calcMode="linear" keyTimes={OFFSET.keyTimes} values={OFFSET.values} />
              <animate attributeName="display" dur="2s" repeatCount="indefinite" calcMode="discrete" keyTimes="0;0.001134;0.990559;1" values="none;inline;none;none" />
            </path>
            <circle cx="-156.5" cy="-62" r="7" fill={ink} stroke="none" display="none">
              <animate attributeName="display" dur="2s" repeatCount="indefinite" calcMode="discrete" keyTimes={DOT_TIMES} values="none;inline;none;none" />
            </circle>
          </g>
          {/* With reduced motion: the word, still. */}
          <g className="hidden motion-reduce:inline">
            <path d={STROKE} pathLength={100} strokeDasharray={`${WORD.length} 100`} strokeDashoffset={-WORD.start} />
            <circle cx="-156.5" cy="-62" r="7" fill={ink} stroke="none" />
          </g>
        </g>
      </svg>
      <span className="sr-only">{label}</span>
    </div>
  );
}

/** Loading state for a page inside the app's frame. */
export function PageLoader() {
  return (
    <div className="flex min-h-[55vh] items-center justify-center">
      <BrandLoader className="w-[min(22rem,72vw)]" />
    </div>
  );
}

/** Loading state for a whole screen, such as the sign-in pages. */
export function ScreenLoader() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-6">
      <BrandLoader className="w-[min(24rem,78vw)]" />
    </div>
  );
}
