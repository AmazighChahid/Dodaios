/**
 * What the shipped live call (`lib/realtimeAudio.ts`) asks of, and tells, the
 * conversation of the voice cards. Nothing while no conversation runs, so any
 * other live call goes on as shipped. No import: that file is part of the page's
 * first load.
 */
export interface CallLine {
  /** The microphone, asked for in the same tap, or null: the call asks for its own. */
  microphone(): Promise<MediaStream> | null;
  /** Settled once the app knows which chat the call belongs to: its session reads that as it starts. */
  ready(): Promise<void>;
  /** A step of the opening is reached. */
  mark(phase: string): void;
  /** Where a voice passes through: the person's microphone, or the assistant's. */
  sound(who: "me" | "kael", node: AudioNode): void;
  /** The call could not open, with the cause itself. */
  failed(error: unknown): void;
}

let line: CallLine | null = null;

export function setCallLine(next: CallLine | null): void {
  line = next;
}

export function callMicrophone(): Promise<MediaStream> | null {
  return line?.microphone() ?? null;
}

export function callReady(): Promise<void> {
  return line?.ready() ?? Promise.resolve();
}

export function callMark(phase: string): void {
  line?.mark(phase);
}

export function callSound(who: "me" | "kael", node: AudioNode): void {
  line?.sound(who, node);
}

export function callFailed(error: unknown): void {
  line?.failed(error);
}
