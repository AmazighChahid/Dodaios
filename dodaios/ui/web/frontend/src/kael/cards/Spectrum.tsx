import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";
import type { Activity } from "./activity";
import { readBands, type Speaker } from "./sound";

/**
 * The two spectra of the conversation. The row of capsules, its build-up from
 * left to right and the glow that crosses it are those of the player of
 * Écoutine (`WaveScrubber.swift`); here the person's row moves with their
 * voice, and the assistant's says what it is doing by colour, shape and movement.
 */

/** One bar at a moment: its height and its strength, 0..1. */
interface Bar { height: number; glow: number }
/** `place` 0..1 from left to right, `time` in seconds since the state began. */
type Shape = (place: number, index: number, time: number) => Bar;

const GAP = 3;
/** Two sides of the middle share a tone, so half the bars are bands. */
const MY_BARS = 58;
const KAEL_BARS = 29;

/** Écoutine's times (`Tokens.swift`), in seconds. */
const BUILD_RISE = 0.36;
const BUILD_STAGGER = 0.54;
const SWEEP = 1.8;
const SWEEP_HALF = 0.12;

const bell = (distance: number, width: number) => Math.exp(-((distance / width) ** 2));
const wave = (time: number, period: number) => 0.5 + 0.5 * Math.sin((2 * Math.PI * time) / period);

/** An uneven outline that stays the same: work has a body, unlike a thought. */
const outline = (index: number) => 0.42 + 0.3 * Math.abs(Math.sin(index * 1.7)) + 0.22 * Math.abs(Math.sin(index * 0.6 + 1));

const SHAPES: Readonly<Record<Exclude<Activity, "speaking">, Shape>> = {
  rest: () => ({ height: 0, glow: 0.3 }),
  connecting: (place, _index, time) => ({ height: 0, glow: 0.25 + 0.55 * bell(place - ((time / 1.6) % 1.4) + 0.2, 0.16) }),
  // A hill that breathes in the middle.
  thinking: (place, _index, time) => {
    const hill = bell(place - 0.5, 0.22);
    return { height: hill * (0.3 + 0.3 * wave(time, 3)), glow: 0.35 + 0.65 * hill };
  },
  // One narrow peak that looks from one end to the other.
  searching: (place, _index, time) => {
    const peak = bell(place - (0.5 + 0.44 * Math.sin((2 * Math.PI * time) / 2.6)), 0.075);
    return { height: 0.06 + 0.9 * peak, glow: 0.35 + 0.65 * peak };
  },
  // Built from left to right, then a glow goes across, again and again.
  working: (place, index, time) => {
    const height = outline(index);
    const rise = Math.min(1, Math.max(0, (time - BUILD_STAGGER * place) / BUILD_RISE));
    if (time < BUILD_RISE + BUILD_STAGGER) return { height: height * (1 - (1 - rise) ** 3), glow: 0.35 + 0.65 * Math.sin(Math.PI * rise) };
    const phase = ((time - BUILD_RISE - BUILD_STAGGER) / SWEEP) % 1;
    const distance = Math.abs(place - (-SWEEP_HALF + phase * (1 + 2 * SWEEP_HALF)));
    return { height, glow: 0.35 + (distance < SWEEP_HALF ? 0.325 * (1 + Math.cos((Math.PI * distance) / SWEEP_HALF)) : 0) };
  },
  // The whole row calls, high at both ends.
  waiting: (place, _index, time) => ({ height: (0.4 + 0.6 * Math.abs(2 * place - 1)) * (0.5 + 0.5 * wave(time, 1.1)), glow: 1 }),
  finished: () => ({ height: 0.34, glow: 0.95 }),
  // Low, with gaps.
  failed: (_place, index) => (index % 4 === 3 ? { height: 0, glow: 0.12 } : { height: 0.16, glow: 1 }),
};

/** With reduced motion nothing moves: a moment of each state that no other looks like. */
const STILL: Readonly<Record<Exclude<Activity, "speaking">, Shape>> = {
  ...SHAPES,
  connecting: SHAPES.rest,
  thinking: (place, index) => SHAPES.thinking(place, index, 0.75),
  searching: (place, index) => SHAPES.searching(place, index, 0.3),
  // A stair that goes up: something is being built.
  working: (place) => ({ height: 0.12 + 0.8 * place, glow: 0.9 }),
  waiting: (place) => ({ height: 0.4 + 0.6 * Math.abs(2 * place - 1), glow: 1 }),
};

const COLOURS: Readonly<Record<Activity, string>> = {
  rest: "text-muted-foreground",
  connecting: "text-muted-foreground",
  speaking: "text-foreground",
  thinking: "text-[hsl(var(--kael-thinking))]",
  searching: "text-[hsl(var(--kael-searching))]",
  working: "text-[hsl(var(--kael-at-work))]",
  waiting: "text-[hsl(var(--kael-waiting))]",
  finished: "text-success",
  failed: "text-destructive",
};

/** The colour of what the assistant does, for its word too. */
export function activityColour(activity: Activity): string {
  return COLOURS[activity];
}

/** Follows a voice: its low tones in the middle, its high ones at both ends. */
function voiceShape(who: Speaker, bars: number): () => Shape {
  const bands = new Float32Array(Math.ceil(bars / 2));
  return () => {
    readBands(who, bands);
    return (_place, index) => {
      const height = bands[Math.floor(Math.abs(index - (bars - 1) / 2))] ?? 0;
      return { height, glow: 0.45 + 0.55 * Math.min(1, height * 3) };
    };
  };
}

const REST = () => SHAPES.rest;
/** How often the row changes with reduced motion: in steps, not as a movement. */
const STILL_MS = 400;

function Row({ bars, frame, still, className, testId, state }: {
  bars: number;
  /** The shape of this moment; a new function starts a new state. */
  frame: () => Shape;
  still: () => Shape;
  className: string;
  testId: string;
  state: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  /** What is drawn now: the next state grows out of it. */
  const drawn = useRef<Bar[]>([]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const began = performance.now();
    let before = began;
    let handle = 0;
    let timer = 0;
    let colour = "";
    let colourAt = 0;

    const draw = () => {
      const now = performance.now();
      const width = element.clientWidth;
      const height = element.clientHeight;
      const scale = window.devicePixelRatio || 1;
      if (element.width !== Math.round(width * scale) || element.height !== Math.round(height * scale)) {
        element.width = Math.round(width * scale);
        element.height = Math.round(height * scale);
      }
      // The theme can change while it runs.
      if (!colour || now - colourAt > 1_000) { colour = getComputedStyle(element).color; colourAt = now; }
      const thickness = Math.max(2, (width - GAP * (bars - 1)) / bars);
      const shape = (calm.matches ? still : frame)();
      const passed = now - before;
      before = now;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      context.strokeStyle = colour;
      context.lineCap = "round";
      context.lineWidth = thickness;
      for (let index = 0; index < bars; index += 1) {
        const next = shape(index / (bars - 1), index, (now - began) / 1000);
        const bar = drawn.current[index] ??= { height: 0, glow: 0.3 };
        // Up at once, down softly, as a voice is seen on a meter.
        const pace = calm.matches ? 1 : 1 - Math.exp(-passed / (next.height > bar.height ? 45 : 130));
        bar.height += (next.height - bar.height) * pace;
        bar.glow += (next.glow - bar.glow) * pace;
        // Round ends are part of the height: at rest a bar is a dot.
        const half = Math.max(0.01, (Math.min(1, bar.height) * (height - thickness)) / 2);
        const x = thickness / 2 + index * (thickness + GAP);
        context.globalAlpha = Math.min(1, Math.max(0, bar.glow));
        context.beginPath();
        context.moveTo(x, height / 2 - half);
        context.lineTo(x, height / 2 + half);
        context.stroke();
      }
    };
    const loop = () => {
      draw();
      if (calm.matches) timer = window.setTimeout(loop, STILL_MS);
      else handle = window.requestAnimationFrame(loop);
    };
    loop();
    return () => {
      window.cancelAnimationFrame(handle);
      window.clearTimeout(timer);
    };
  }, [bars, frame, still, className]);

  return (
    <div data-testid={testId} data-state={state} aria-hidden className="h-full w-full">
      <canvas ref={canvas} className={cn("block h-full w-full", className)} />
    </div>
  );
}

const mine = voiceShape("me", MY_BARS);
const kaels = voiceShape("kael", KAEL_BARS);

/** The person's voice; a row of dots while they are silent or the microphone is off. */
export function MySpectrum({ on, className }: { on: boolean; className?: string }) {
  const frame = on ? mine : REST;
  return (
    <div className={className}>
      <Row bars={MY_BARS} frame={frame} still={frame} className={on ? "text-accent" : "text-muted-foreground"}
        testId="kael-call-spectrum-me" state={on ? "on" : "off"} />
    </div>
  );
}

const FRAMES = Object.fromEntries(Object.entries(SHAPES).map(([name, shape]) => [name, () => shape])) as Record<keyof typeof SHAPES, () => Shape>;
const STILLS = Object.fromEntries(Object.entries(STILL).map(([name, shape]) => [name, () => shape])) as Record<keyof typeof STILL, () => Shape>;

/** The assistant: half as many bars, twice as wide; its voice when it speaks, otherwise what it does. */
export function KaelSpectrum({ activity, className }: { activity: Activity; className?: string }) {
  return (
    <div className={className}>
      <Row bars={KAEL_BARS} frame={activity === "speaking" ? kaels : FRAMES[activity]} still={activity === "speaking" ? kaels : STILLS[activity]}
        className={COLOURS[activity]} testId="kael-call-spectrum-kael" state={activity} />
    </div>
  );
}
