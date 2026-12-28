"use client";

import * as React from "react";
import { Pause, Play } from "lucide-react";
import { BrandLogo } from "@/components/shell/brand-logo";
import { beamAngle, beamY, line, NARROW, SCENE_COUNT, SCENE_SECONDS, smooth, spread, toPath, WIDE, type Stage } from "./line";
import { CHAPTERS, Scenes } from "./scenes";
import "./film.css";

type Look = { colour: [number, number, number]; turn: number; tilt: number; near: number };
/** Each scene has a colour, which the line and the light take on, and a place for the camera. */
const LOOKS: Look[] = [
  { colour: [255, 193, 77], turn: 9, tilt: 3, near: 0 },
  { colour: [112, 168, 255], turn: -7, tilt: 4, near: 40 },
  { colour: [189, 164, 255], turn: 12, tilt: 6, near: 50 },
  { colour: [79, 214, 232], turn: -9, tilt: 4, near: 10 },
  { colour: [255, 155, 102], turn: 8, tilt: 5, near: 0 },
  { colour: [61, 220, 155], turn: -3, tilt: 8, near: -50 },
];
const POINTS = 340;
/** Width of one ledger page in film.css, after which the paper repeats. */
const PAPER = 620;
/** With reduced motion the film stands still at the end of a scene, where everything is on screen. */
const STILL_AT = SCENE_SECONDS - 0.05;

/** Figures out of focus, in front of the stage and behind it: text, place, depth, seconds to drift by. */
const FIGURES: [text: string, left: string, top: string, depth: number, seconds: number][] = [
  ["1,800", "46%", "-6%", -300, 44],
  ["₹", "93%", "26%", 200, 38],
  ["Dr", "48%", "66%", 260, 25],
  ["23,600", "24%", "62%", -340, 48],
  ["18%", "74%", "-3%", 180, 31],
  ["Cr", "60%", "84%", 240, 27],
  ["9,440", "82%", "82%", -260, 40],
  ["₹", "-4%", "66%", 300, 23],
];

type Room = { stage: Stage; narrow: boolean; cx: number; cy: number; scale: number; width: number; height: number; xs: number[] };

function measure(width: number, height: number): Room {
  // The same question film.css asks, so script and styles never disagree.
  const narrow = !window.matchMedia("(min-width: 1024px)").matches;
  // The sign-in card stands on the right; film.css gives its column the same width.
  const card = narrow ? 0 : Math.min(600, Math.max(440, width * 0.36));
  const cx = (width - card) / 2;
  // On a phone the pictures reach from 150 above the middle to 122 below it, between logo and title.
  const small = Math.min(width / 460, (height - 156) / 272);
  const cy = narrow ? 54 + 150 * small : 96 + (height - 96 - 262) / 2;
  const scale = narrow ? small : Math.min((width - card) / 800, (height - 340) / 370, 1.6);
  // The right side turns away from the camera, so the line runs on well past the edge there.
  return { stage: narrow ? NARROW : WIDE, narrow, cx, cy, scale, width, height, xs: spread((-cx - 160) / scale, (width * 1.3 - cx + 160) / scale, POINTS) };
}

/**
 * The film on the sign-in pages: one line that becomes a voice, a balance, a signature,
 * a bank match, a GST sum and a profit chart, with the site's own screens around it.
 * It is drawn live, needs no video file, and never holds up signing in.
 */
export function SignInFilm() {
  const root = React.useRef<HTMLDivElement>(null);
  const camera = React.useRef<HTMLDivElement>(null);
  const anchor = React.useRef<HTMLDivElement>(null);
  const path = React.useRef<SVGPathElement>(null);
  const area = React.useRef<SVGPathElement>(null);
  const ink = React.useRef<SVGSVGElement>(null);
  const paper = React.useRef<HTMLElement>(null);
  const drawing = React.useRef<SVGGElement>(null);
  const spark = React.useRef<SVGGElement>(null);
  const debit = React.useRef<HTMLDivElement>(null);
  const credit = React.useRef<HTMLDivElement>(null);
  const pans = React.useMemo(() => ({ debit, credit }), []);

  const clock = React.useRef({ scene: 0, t: 0, playing: true, still: false });
  const [scene, setScene] = React.useState(0);
  const [runs, setRuns] = React.useState<readonly number[]>(() => Array(SCENE_COUNT).fill(0));
  const [playing, setPlaying] = React.useState(true);
  const [still, setStill] = React.useState(false);

  const cutTo = React.useCallback((next: number) => {
    const c = clock.current;
    c.scene = next;
    c.t = c.still ? STILL_AT : 0;
    c.playing = !c.still;
    setPlaying(c.playing);
    setScene(next);
    setRuns((r) => r.map((n, i) => (i === next ? n + 1 : n)));
  }, []);

  React.useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      clock.current = { scene: 1, t: STILL_AT, playing: false, still: true };
      setStill(true);
      setPlaying(false);
      setScene(1);
    }

    let room = measure(el.clientWidth, el.clientHeight);
    const place = () => {
      room = measure(el.clientWidth, el.clientHeight);
      el.toggleAttribute("data-narrow", room.narrow);
      el.style.setProperty("--cx", `${room.cx}px`);
      el.style.setProperty("--cy", `${room.cy}px`);
      if (anchor.current) anchor.current.style.transform = `translate(${room.cx}px, ${room.cy}px) scale(${room.scale})`;
      drawing.current?.setAttribute("transform", `translate(${room.cx} ${room.cy}) scale(${room.scale})`);
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(el);

    // The camera follows the pointer a little, which gives the stage its depth.
    const aim = { x: 0, y: 0 };
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      aim.x = (e.clientX / window.innerWidth - 0.5) * 2;
      aim.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    // While someone types their details the film steps back.
    const onInput = () => el.toggleAttribute("data-quiet", [...document.querySelectorAll<HTMLInputElement>("[data-sign-in] input")].some((i) => i.value !== ""));
    document.addEventListener("input", onInput);
    // Entrances run on the browser's own clock, so a scene starts afresh after the tab was hidden.
    const onVisible = () => {
      const c = clock.current;
      if (document.visibilityState === "visible" && c.playing) cutTo(c.scene);
    };
    document.addEventListener("visibilitychange", onVisible);

    const view = { turn: 0, tilt: 0, near: 0, way: 0, colour: [...LOOKS[clock.current.scene].colour] };
    let last = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const c = clock.current;
      const step = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (c.playing) {
        c.t += step;
        if (c.t >= SCENE_SECONDS) {
          c.t -= SCENE_SECONDS;
          c.scene = (c.scene + 1) % SCENE_COUNT;
          setScene(c.scene);
        }
      } else if (!c.still) return;

      const look = LOOKS[c.scene];
      const ease = c.still ? 1 : 1 - Math.exp(-step * 2.1);
      const sway = c.still ? 0 : now / 1000;
      view.turn += (look.turn + Math.sin(sway * 0.45) * 1.6 + (c.still ? 0 : aim.x * 3) - view.turn) * ease;
      view.tilt += (look.tilt + Math.sin(sway * 0.33) * 1 - (c.still ? 0 : aim.y * 2) - view.tilt) * ease;
      // A slow push in through every scene, as a camera on rails would do it.
      view.near += (look.near + c.t * 9 - view.near) * ease;
      view.colour = view.colour.map((v, i) => v + (look.colour[i] - v) * ease);
      const flat = room.narrow ? 0.4 : 1;
      if (camera.current) camera.current.style.transform = `translateZ(${(view.near * flat).toFixed(1)}px) rotateX(${(view.tilt * flat).toFixed(2)}deg) rotateY(${(view.turn * flat).toFixed(2)}deg)`;

      // The camera travels along the ledger: slowly within a scene, fast on the way to the next.
      if (c.playing) view.way = (view.way + step * (26 + 1150 * Math.sin(Math.PI * Math.min(1, c.t / 1.1)) ** 2)) % PAPER;
      if (paper.current) paper.current.style.transform = `translate3d(${-view.way.toFixed(1)}px, 0, -420px)`;

      const points = line(room.xs, c.scene, c.t, room.stage);
      const d = toPath(points);
      path.current?.setAttribute("d", d);
      ink.current?.style.setProperty("color", `rgb(${view.colour.map(Math.round).join(" ")})`);
      if (area.current) {
        const shown = c.scene === 5 ? smooth(c.t / 1.6) : c.scene === 0 ? 1 - smooth(c.t / 0.5) : 0;
        area.current.style.opacity = String(shown);
        if (shown > 0) area.current.setAttribute("d", `${d}V240H${points[0].x.toFixed(0)}Z`);
      }
      if (spark.current) {
        const u = (c.t / SCENE_SECONDS) * 2 % 1;
        const p = points[Math.min(points.length - 1, Math.floor(smooth(u) * points.length))];
        spark.current.setAttribute("transform", `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`);
        spark.current.style.opacity = c.still ? "0" : String(Math.min(1, Math.sin(u * Math.PI) * 1.6));
      }
      if (c.scene === 1) {
        const x = room.narrow ? 112 : 190;
        const turn = (beamAngle(c.t) * -14).toFixed(2);
        if (debit.current) debit.current.style.transform = `translate(${-x}px, ${beamY(-x, c.t, room.stage.reach).toFixed(1)}px) rotate(${turn}deg)`;
        if (credit.current) credit.current.style.transform = `translate(${x}px, ${beamY(x, c.t, room.stage.reach).toFixed(1)}px) rotate(${turn}deg)`;
      }
    };
    frame = requestAnimationFrame(draw);
    el.setAttribute("data-ready", "");

    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("input", onInput);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [cutTo]);

  const toggle = () => {
    clock.current.playing = !clock.current.playing;
    setPlaying(clock.current.playing);
  };

  return (
    <section ref={root} className="fm surface-ink" data-paused={(!playing && !still) || undefined} data-still={still || undefined} aria-label="What BIZACC does">
      <div aria-hidden className="fm-show">
        {CHAPTERS.map((c, i) => (
          <i key={c.name} className="fm-light" data-scene={i} data-on={i === scene || undefined} />
        ))}
        <div className="fm-stage">
          <div ref={camera} className="fm-camera">
            <i ref={paper} className="fm-paper" />
            {FIGURES.map(([text, left, top, depth, seconds], i) => (
              <span key={i} className="fm-figure" style={{ left, top, "--z": `${depth}px`, "--blur": `${Math.abs(depth) / 60}px`, "--len": `${seconds}s`, "--d": `${-i * 3.1}s` } as React.CSSProperties}>
                {text}
              </span>
            ))}
            <svg ref={ink} className="fm-line" data-over={scene === 2 || scene === 3 || undefined}>
              <defs>
                <linearGradient id="fm-ink" x1="-1" x2="1" gradientUnits="userSpaceOnUse" gradientTransform="scale(620 1)">
                  <stop offset="0" stopColor="currentColor" stopOpacity="0.25" />
                  <stop offset="0.3" stopColor="currentColor" />
                  <stop offset="0.5" stopColor="#fff" />
                  <stop offset="0.7" stopColor="currentColor" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0.25" />
                </linearGradient>
                <linearGradient id="fm-under" x1="0" x2="0" y1="-80" y2="170" gradientUnits="userSpaceOnUse">
                  <stop offset="0" stopColor="currentColor" stopOpacity="0.34" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
                <radialGradient id="fm-spark">
                  <stop offset="0" stopColor="#fff" />
                  <stop offset="0.25" stopColor="currentColor" stopOpacity="0.6" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </radialGradient>
                <path ref={path} id="fm-path" />
              </defs>
              <g ref={drawing} fill="none" strokeLinecap="round" strokeLinejoin="round">
                <path ref={area} fill="url(#fm-under)" />
                <use href="#fm-path" stroke="currentColor" strokeWidth="22" opacity="0.05" />
                <use href="#fm-path" stroke="currentColor" strokeWidth="10" opacity="0.12" />
                <use href="#fm-path" stroke="url(#fm-ink)" strokeWidth="2.6" />
                <g ref={spark}>
                  <circle r="26" fill="url(#fm-spark)" />
                  <circle r="3" fill="#fff" />
                </g>
              </g>
            </svg>
            <div ref={anchor} className="fm-anchor">
              <Scenes scene={scene} runs={runs} pans={pans} />
            </div>
          </div>
        </div>
        <div className="fm-shade" />
      </div>

      <BrandLogo className="fm-logo" />

      <div className="fm-foot">
        <div aria-hidden className="fm-captions">
          {CHAPTERS.map((c, i) => (
            <div key={`${i}-${runs[i]}`} className="fm-caption" data-on={i === scene || undefined}>
              <p className="fm-title">
                {c.title.split(" ").map((word, w) => (
                  <React.Fragment key={w}>
                    <span>
                      <span style={{ "--d": `${0.25 + w * 0.09}s` } as React.CSSProperties}>{word}</span>
                    </span>{" "}
                  </React.Fragment>
                ))}
              </p>
              <p className="fm-text">{c.text}</p>
            </div>
          ))}
        </div>
        <div className="fm-bar">
          {!still && (
            <button type="button" className="fm-play" onClick={toggle} aria-label={playing ? "Pause the film" : "Play the film"}>
              {playing ? <Pause /> : <Play />}
            </button>
          )}
          <ol>
            {CHAPTERS.map((c, i) => (
              <li key={c.name} data-on={i === scene || undefined} data-done={i < scene || undefined}>
                <button type="button" onClick={() => cutTo(i)} aria-label={`${c.name}. ${c.title} ${c.text}`} aria-current={i === scene || undefined}>
                  <span className="fm-track">
                    <i key={runs[i]} style={{ "--len": `${SCENE_SECONDS}s` } as React.CSSProperties} />
                  </span>
                  <span className="fm-name">{c.name}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
