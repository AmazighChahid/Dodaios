/**
 * What happened while the microphone of the voice cards opened, as one short
 * note on the app's machine: `<data dir>/kael/client-reports.jsonl`, lines with
 * `"report": "mic"`. Times, states and error names only: never a sound, never
 * a word of what was said.
 *
 * One note when the card screen has the microphone (`"stage": "reserved"`), then
 * for each opening one when sound first arrives (`"opened"`) and one when it is
 * off again (`"ended"`), with the same `id`.
 */
import { buildName, postReport } from "@/kael/phone/reportClient";
import { sinceReading } from "@/kael/reader/replyReader";

/** What opened the microphone. `cards`: the card screen, which holds it silent. */
export type OpenedBy = "swipe" | "reply" | "key" | "button" | "retry" | "cards";
/** How it went off. */
export type EndedBy = "sent" | "edited" | "left" | "call" | "failed";

/** One attempt to get sound; the times are ms since the opening began. */
export interface MicStep {
  why: string;
  raw: boolean;
  /** The microphone was held already: nothing had to be asked for. */
  held?: boolean;
  session?: string;
  mic?: number;
  running?: number;
  worklet?: number;
  sound?: number;
  context?: string;
  rate?: number;
  muted?: boolean;
  error?: string;
}

/** One listening session, same clock. */
export interface SessionMarks {
  asked?: number;
  offer?: number;
  socket?: number;
  answer?: number;
  ready?: number;
  heard?: number;
  carriedMs?: number;
  error?: string;
}

/** A note stays under the route's 4 KB. */
const MAX_STEPS = 6;
const MAX_WAITING = 20;

/** Notes that could not leave (the connection was down): they go with the next one. */
let waiting: Record<string, unknown>[] = [];
let sending = false;
let openings = 0;

async function flush(): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    while (waiting.length) {
      const note = waiting[0];
      if (!(await postReport(note))) return;
      waiting = waiting.filter((other) => other !== note);
    }
  } finally {
    sending = false;
  }
}
window.addEventListener("online", () => void flush());

function pageSession(): { type?: string; state?: string } | undefined {
  return (navigator as Navigator & { audioSession?: { type?: string; state?: string } }).audioSession;
}

export function errorName(error: unknown): string {
  return error instanceof Error || error instanceof DOMException ? error.name : typeof error;
}

export class MicTrace {
  /** What the browser says about the permission; Safari may say "prompt" even when it will not ask. */
  permission: string | null = null;
  private readonly startedAt = performance.now();
  private readonly steps: MicStep[] = [];
  private readonly sessions: SessionMarks[] = [];
  private readonly head: Record<string, unknown>;
  private repairs = -1;
  private firstSound: number | null = null;

  constructor(by: OpenedBy) {
    openings += 1;
    this.head = {
      report: "mic",
      id: `${Date.now().toString(36)}-${openings}`,
      build: buildName(),
      by,
      turn: openings,
      sinceReadingMs: sinceReading(),
      // Whether the browser counts the gesture as one: a drag may not be.
      gesture: navigator.userActivation?.isActive ?? null,
      sessionBefore: pageSession()?.type ?? null,
    };
    navigator.permissions?.query({ name: "microphone" as PermissionName }).then(
      (status) => { this.permission = status.state; },
      (error: unknown) => { this.permission = errorName(error); },
    );
  }

  /** Ms since the opening began. */
  now(): number {
    return Math.round(performance.now() - this.startedAt);
  }

  step(why: string, raw: boolean): MicStep {
    this.repairs += 1;
    const step: MicStep = { why, raw, session: pageSession()?.type };
    // The first ones and the latest say the most.
    if (this.steps.length === MAX_STEPS) this.steps.splice(MAX_STEPS - 2, 1);
    this.steps.push(step);
    return step;
  }

  session(): SessionMarks {
    const marks: SessionMarks = {};
    this.sessions.push(marks);
    return marks;
  }

  /** Sound arrives for the first time. */
  opened(): void {
    if (this.firstSound !== null) return;
    this.firstSound = this.now();
    this.send("opened", {});
  }

  /** The device gave the microphone to the card screen; it hears nothing yet. */
  reserved(): void {
    this.send("reserved", {});
  }

  ended(by: EndedBy, error: string | null, cause: string | null): void {
    this.send("ended", { endedBy: by, error, cause });
  }

  private send(stage: string, extra: Record<string, unknown>): void {
    const note = {
      ...this.head,
      stage,
      ...extra,
      totalMs: this.now(),
      soundMs: this.firstSound,
      repairs: this.repairs,
      permission: this.permission,
      visible: document.visibilityState === "visible",
      sessionState: pageSession()?.state ?? null,
      steps: this.steps,
      sessions: this.sessions,
    };
    // A copy: the attempts go on being filled in while it waits to leave.
    waiting = [...waiting.slice(1 - MAX_WAITING), JSON.parse(JSON.stringify(note)) as Record<string, unknown>];
    void flush();
  }
}
