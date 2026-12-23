/**
 * The microphone of the voice cards: what the person says, as text they can correct.
 *
 * The sound goes to GPT-Live over WebRTC and only its transcript comes back
 * (`earSession.ts`). Nothing here sends a message: a pause ends nothing, and
 * the text stays until it is taken.
 *
 * An iPhone does not open its microphone every time, and says so in many ways:
 * a request that never answers, an audio context that never runs, a track it
 * muted, a stream of zeros. So "listening" is what arrives, not what was asked
 * for: a watch looks at the sound itself, and while there is none it opens the
 * microphone again, then with a new context, for a few seconds. What was heard
 * meanwhile is kept and handed to the session that writes it.
 *
 * The microphone itself is held by the card screen (`microphone.ts`): here it is
 * only let hear, and silenced again.
 */
import { useSyncExternalStore } from "react";

import { audioSession, inCall, restSound } from "@/kael/reader/replyReader";
import type { PreparedRealtimeAudio } from "@/lib/realtimeAudioPreparation";
import { releaseRealtimeAudio } from "@/lib/realtimeAudioPreparation";
import { useEventStore } from "@/store/events";
import { useHomeStore } from "@/store/home";
import { EarSession, type SessionError } from "./earSession";
import { errorName, MicTrace, type EndedBy, type MicStep, type OpenedBy } from "./micTrace";
import {
  hear, letMicrophoneGo, microphoneReady, openMicrophone, prepareAudio, switchVoiceProcessing, takeAudio, voiceProcessingOff,
} from "./microphone";

/** `asking`: the browser waits for the person's permission. `recovering`: the sound stopped, it is being brought back. */
export type MicPhase = "off" | "opening" | "asking" | "listening" | "recovering" | "closing";
/** Why the microphone is off: the keys of `kael.cards.mic_error` in the locales. */
export type MicError = SessionError | "refused" | "missing" | "busy" | "lost" | "silent" | "no_answer" | "in_call";

export interface DictationState {
  phase: MicPhase;
  error: MicError | null;
  /** The text so far: earlier stretches and what was typed. */
  written: string;
  /** What the open microphone has heard since, still growing. */
  live: string;
}

let state: DictationState = { phase: "off", error: null, written: "", live: "" };
const listeners = new Set<() => void>();

function set(patch: Partial<DictationState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDictation(): DictationState {
  return useSyncExternalStore(subscribe, () => state);
}

function join(before: string, after: string): string {
  const next = after.trim();
  if (!before.trim()) return next;
  if (!next) return before;
  return /\s$/.test(before) ? before + next : `${before} ${next}`;
}

/** Everything the card shows as the message. */
export function wholeText({ written, live }: DictationState): string {
  return join(written, live);
}

export function setWritten(written: string): void {
  set({ written });
}

/** The text is on its way to the chat: the card starts empty again. */
export function takeText(): string {
  const text = wholeText(state).trim();
  set({ written: "", live: "" });
  unwritten = null;
  return text;
}

/** A message that did not leave comes back before whatever was said since. */
export function putBack(text: string): void {
  set({ written: join(text, state.written) });
}

class MicFailure extends Error {
  constructor(readonly reason: MicError, options?: ErrorOptions) {
    super(`Dictation failed: ${reason}`, options);
  }
}

export function micReason(error: unknown): MicError {
  const name = errorName(error);
  if (name === "NotAllowedError" || name === "SecurityError") return "refused";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "unavailable";
}
/** Asking again changes nothing: only the person can. */
const FINAL: ReadonlySet<MicError> = new Set<MicError>(["refused", "missing", "no_answer"]);
const FINAL_SESSION: ReadonlySet<MicError> = new Set<MicError>(["sign_in", "not_offered", "limit"]);

const WATCH_MS = 200;
/** No sound for this long: the card stops saying that it listens. */
const QUIET_SHOWN_MS = 1_000;
/** Then what is wrong is replaced: a track the system muted, a context that gives nothing, a stream of zeros. */
const MUTED_MS = 600;
const NO_FRAMES_MS = 1_200;
const ZEROS_MS = 2_500;
const RETRY_MS = 300;
/** All of it together; past this the person is told. */
const NO_SOUND_MS = 8_000;
const MAX_REPAIRS = 12;
/** A request without an answer: either the browser asks the person, or it is stuck. */
const REQUEST_MS = 2_500;
/** The audio code comes from the page's own cache: later than this, the context is stuck. */
const WORKLET_MS = 1_500;
const PERMISSION_MS = 20_000;
const MAX_SESSIONS = 5;
const SESSION_RETRY_MS = 500;

/** Louder than this is taken for a voice (0..1). */
const VOICE_LEVEL = 0.008;
/** The microphone is closed: how long the last words are waited for. */
const LAST_WORDS_SENT_MS = 25_000;
const LAST_WORDS_QUIET_MS = 1_800;
const LAST_WORDS_MAX_MS = 10_000;

/** The recording kept in memory for a session that has to start over: 20 ms packets, twenty seconds. */
interface Packet { at: number; rate: number; pcm: Int16Array }
const MAX_PACKETS = 1_000;
/** A session that broke off is heard again from a little before its last finished sentence. */
const OVERLAP_MS = 500;
const UNWRITTEN_KEPT_MS = 120_000;

/** What a failed opening recorded and nothing wrote down: the next one writes it. */
let unwritten: { at: number; packets: Packet[] } | null = null;

/** Whether something was recorded, not only the zeros of a mute microphone. */
function hasSound(packets: Packet[]): boolean {
  return packets.some(({ pcm }) => pcm.some((sample) => sample !== 0));
}

function samplesOf(packets: Packet[], rate: number): Float32Array<ArrayBuffer> | null {
  if (!hasSound(packets)) return null;
  const lengths = packets.map((packet) => Math.round((packet.pcm.length * rate) / packet.rate));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const samples = new Float32Array(total);
  let at = 0;
  packets.forEach(({ pcm }, index) => {
    const step = pcm.length / lengths[index];
    for (let i = 0; i < lengths[index]; i++) samples[at + i] = pcm[Math.min(pcm.length - 1, Math.floor(i * step))] / 32768;
    at += lengths[index];
  });
  return samples;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** One opening of the microphone; `end` lets go of all of it, at once and once. */
class Dictation {
  private over = false;
  private readonly trace: MicTrace;
  private audio: PreparedRealtimeAudio | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private capture: AudioWorkletNode | null = null;
  private session: EarSession | null = null;
  private readonly sessions: EarSession[] = [];
  private packets: Packet[] = [];
  private step: MicStep | null = null;
  private readonly watch: number;

  /** The microphone is being opened (again) right now. */
  private repairing = false;
  /** The browser waits for the person's answer. */
  private asking = false;
  /** Attempts since the last sound, and in all. */
  private tries = 0;
  private repairs = 0;
  /** Sessions in a row that broke off before they had heard everything. */
  private sessionFails = 0;
  private lastProblem: MicError = "unavailable";
  private lastCause: string | null = null;

  /** Moments, on `performance.now()`'s clock. */
  private since = performance.now();
  private watchedAt = performance.now();
  private heldUp = false;
  private attachedAt = 0;
  private mutedAt = 0;
  private frameAt = 0;
  private soundAt = 0;
  private voiceAt = 0;
  private loudness = 0;

  /** The part of `heard()` already moved into `written` (the person is editing it). */
  private folded = "";
  private closingSince: Promise<boolean> | null = null;

  /** Runs inside the gesture: the first request for the microphone leaves from there. */
  constructor(by: OpenedBy) {
    this.trace = new MicTrace(by);
    if (!navigator.mediaDevices?.getUserMedia) {
      this.trace.ended("failed", "missing", "no_media_devices");
      throw new MicFailure("missing");
    }
    if (unwritten && performance.now() - unwritten.at < UNWRITTEN_KEPT_MS) {
      this.packets = unwritten.packets;
      this.voiceAt = performance.now();
    }
    unwritten = null;
    this.watch = window.setInterval(this.look, WATCH_MS);
    document.addEventListener("visibilitychange", this.onVisible);
  }

  start(): void {
    void this.bring("start", true, true);
  }

  // ------------------------------------------------------------ microphone

  /** Opens the microphone, the audio context or both, and connects them. */
  private async bring(why: string, newStream: boolean, newContext: boolean): Promise<void> {
    this.repairing = true;
    const step = this.trace.step(why, voiceProcessingOff());
    this.step = step;
    try {
      this.detach();
      if (newStream) this.stream = null;
      const replaced = newContext || !this.audio;
      if (replaced) {
        const before = this.audio;
        this.audio = null;
        if (before) void releaseRealtimeAudio(before);
        const next = takeAudio();
        this.audio = next;
        next.context.onstatechange = () => {
          if (this.audio !== next || !this.step) return;
          this.step.context = next.context.state;
          if (next.context.state === "running") this.step.running ??= this.trace.now();
        };
      }
      const audio = this.audio;
      if (!audio) throw new MicFailure("unavailable");
      const { context } = audio;
      step.rate = context.sampleRate;
      this.resume();
      if (newStream) {
        // One that was taken away is asked for again anyway; what gave nothing is replaced.
        const fresh = why !== "start" && why !== "ended" && why !== "muted";
        step.held = !fresh && microphoneReady();
        const stream = await this.request(step, fresh);
        if (this.over) return;
        if (!this.closingSince) this.stream = stream;
        step.mic = this.trace.now();
        // Before, WebKit runs a context only for a gesture, and leaves the
        // promise pending without one; a page that captures needs none.
        this.resume();
      }
      await Promise.race([
        audio.loaded,
        wait(WORKLET_MS).then(() => { throw new MicFailure("unavailable", { cause: new DOMException("The audio worklet did not load.", "TimeoutError") }); }),
      ]);
      if (this.over) return;
      step.worklet = this.trace.now();
      if (!this.session || this.session.closed || replaced) this.renewSession();
      if (this.stream && !this.closingSince) this.attach(context, this.stream);
    } catch (error) {
      if (this.over) return;
      const failure = error instanceof MicFailure ? error : new MicFailure("unavailable", { cause: error });
      step.error = errorName(failure.cause ?? failure);
      this.lastProblem = failure.reason;
      this.lastCause = step.error;
      if (FINAL.has(failure.reason)) { this.fail(failure); return; }
      console.info("The microphone did not open; trying again.", error);
      // With the microphone there, it is the context that is stuck: only that one is replaced.
      if (this.stream && this.audio) {
        void releaseRealtimeAudio(this.audio);
        this.audio = null;
      }
    } finally {
      this.attachedAt = performance.now();
      this.repairing = false;
    }
  }

  private request(step: MicStep, fresh: boolean): Promise<MediaStream> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (): boolean => {
        window.clearTimeout(timer);
        if (this.asking) {
          // The time the person took to answer is not the microphone's.
          this.asking = false;
          this.since = performance.now();
          if (!this.over && !this.closingSince) this.show(this.soundAt ? "recovering" : "opening");
        }
        const first = !settled;
        settled = true;
        return first;
      };
      const giveUp = (reason: MicError) => {
        if (settle()) reject(new MicFailure(reason, { cause: new DOMException("The microphone did not answer.", "TimeoutError") }));
      };
      let timer = window.setTimeout(() => {
        if (this.over) return;
        // Allowed already, and still nothing: stuck. A second request goes through.
        if (this.trace.permission === "granted") { giveUp("unavailable"); return; }
        this.asking = true;
        step.error = "asking";
        if (!this.closingSince) this.show("asking");
        timer = window.setTimeout(() => giveUp("no_answer"), PERMISSION_MS);
      }, REQUEST_MS);
      openMicrophone({ fresh, auto: this.tries > 1 }).then(
        // One that comes after it was given up, or after the card was left, stays silent.
        (stream) => { if (settle()) resolve(stream); },
        (error: unknown) => { if (settle()) reject(new MicFailure(micReason(error), { cause: error })); },
      );
    });
  }

  /** Asks the context to run; asked again as long as it does not, since a request can stay without an answer. */
  private resume(): void {
    const context = this.audio?.context;
    if (!context || context.state === "running" || context.state === "closed") return;
    context.resume().catch((error: unknown) => {
      if (!this.over && this.audio?.context === context) this.lastCause = errorName(error);
    });
  }

  private attach(context: AudioContext, stream: MediaStream): void {
    const now = performance.now();
    this.mutedAt = this.frameAt = 0;
    hear(stream, true);
    this.source = context.createMediaStreamSource(stream);
    const capture = new AudioWorkletNode(context, "pcm-capture");
    this.capture = capture;
    capture.port.onmessage = (event: MessageEvent<ArrayBuffer | { type?: string; rms?: number }>) => {
      if (this.over || this.capture !== capture) return;
      if (event.data instanceof ArrayBuffer) {
        this.packets.push({ at: performance.now(), rate: context.sampleRate, pcm: new Int16Array(event.data) });
        if (this.packets.length > MAX_PACKETS) this.packets.shift();
      } else if (event.data.type === "level") this.onLevel(event.data.rms ?? 0);
    };
    this.source.connect(capture);
    // Silent; connected so that it runs whatever becomes of the session's own branch.
    capture.connect(context.destination);
    if (this.session) this.source.connect(this.session.input);
    this.attachedAt = now;
  }

  private detach(): void {
    if (this.capture) this.capture.port.onmessage = null;
    this.capture?.disconnect();
    this.source?.disconnect();
    this.capture = null;
    this.source = null;
    hear(this.stream, false);
    this.loudness = 0;
  }

  private onLevel(rms: number): void {
    const now = performance.now();
    this.frameAt = now;
    this.loudness = rms;
    // A microphone in a silent room still gives noise: only zeros are no sound.
    if (rms <= 0) return;
    if (this.step && this.step.sound === undefined) this.step.sound = this.trace.now();
    this.soundAt = now;
    this.tries = 0;
    if (rms > VOICE_LEVEL) this.voiceAt = now;
    this.trace.opened();
    void this.session?.open();
    this.show("listening");
  }

  /** The watch over the sound: what the card says, and what is opened again. */
  private readonly look = (): void => {
    const now = performance.now();
    // Once in a row: timers that are always slow must not stop the watch.
    const late = !this.heldUp && now - this.watchedAt > WATCH_MS * 4;
    this.heldUp = late;
    this.watchedAt = now;
    if (this.over) return;
    this.resume();
    if (this.step && this.audio) this.step.context = this.audio.context.state;
    // Hidden, the phone takes the sound away; it is looked at again on return.
    if (this.closingSince || this.asking || document.visibilityState !== "visible") return;
    // The page itself was held up: what arrived meanwhile has not been read yet.
    if (late) { this.since = Math.max(this.since, now - NO_SOUND_MS / 2); this.attachedAt = now; return; }
    if (state.phase === "listening" && now - this.soundAt > QUIET_SHOWN_MS) this.show("recovering");
    if (now - Math.max(this.since, this.soundAt) > NO_SOUND_MS || this.repairs > MAX_REPAIRS) {
      this.fail(new MicFailure(this.soundAt ? "lost" : this.stream ? "silent" : this.lastProblem));
      return;
    }
    if (this.repairing) return;
    const problem = this.problem(now);
    if (!problem) return;
    this.lastCause = problem;
    this.tries += 1;
    this.repairs += 1;
    // The processing the phone does on a voice can be what gives zeros.
    if (problem === "zeros") switchVoiceProcessing();
    // First what seems broken; if that was not it, everything new.
    const context = problem === "no_frames" || problem === "no_context";
    void this.bring(problem, !context || this.tries > 1, context || this.tries > 1);
  };

  private problem(now: number): string | null {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return now - this.attachedAt > RETRY_MS ? "no_stream" : null;
    if (track.readyState === "ended") return "ended";
    if (track.muted) {
      if (this.step) this.step.muted = true;
      this.mutedAt ||= now;
      return now - this.mutedAt > MUTED_MS ? "muted" : null;
    }
    this.mutedAt = 0;
    if (!this.capture) return now - this.attachedAt > RETRY_MS ? "no_context" : null;
    if (now - Math.max(this.attachedAt, this.frameAt) > NO_FRAMES_MS) return "no_frames";
    if (now - Math.max(this.attachedAt, this.soundAt) > ZEROS_MS) return "zeros";
    return null;
  }

  private show(phase: MicPhase): void {
    if (this.over || (this.closingSince && phase !== "closing") || state.phase === phase) return;
    set({ phase });
  }

  /** How loud the microphone is now, 0..1. */
  level(): number {
    return performance.now() - this.frameAt < QUIET_SHOWN_MS ? this.loudness : 0;
  }

  // --------------------------------------------------------------- session

  /** A new session on the present context, given what the one before had not written. */
  private renewSession(): void {
    const audio = this.audio;
    if (!audio) return;
    const { context } = audio;
    const before = this.session;
    const brokeOff = before?.closed ?? false;
    let from = this.packets[0]?.at ?? performance.now();
    let carried: Float32Array<ArrayBuffer> | null = null;
    if (before && !before.closed && before.coveredAt) {
      // It has been sent everything: it only has to finish writing.
      from = performance.now();
      before.drain();
    } else {
      if (before) from = before.coveredAt ? Math.max(before.from, before.finalAt - OVERLAP_MS) : before.from;
      carried = samplesOf(this.packets.filter((packet) => packet.at >= from), context.sampleRate);
      before?.close();
    }
    const next = new EarSession(context, from, carried, this.trace, () => {
      // While the text is being edited, the last words join it at the end (`end`).
      if (!this.over && !this.folded) set({ live: this.heard() });
    }, this.onSessionFail);
    if (before && carried) before.replacedBy = next;
    this.sessions.push(next);
    this.session = next;
    this.source?.connect(next.input);
    if (carried) void next.open(brokeOff ? SESSION_RETRY_MS : 0);
  }

  private readonly onSessionFail = (session: EarSession, reason: SessionError, cause: string): void => {
    // One that only finished writing takes nothing down with it.
    if (this.over || session !== this.session) return;
    this.lastCause = cause;
    this.sessionFails = session.coveredAt ? 1 : this.sessionFails + 1;
    if (FINAL_SESSION.has(reason) || this.sessions.length >= MAX_SESSIONS || this.sessionFails > 1) {
      this.fail(new MicFailure(reason));
      return;
    }
    // While the microphone is being opened, `bring` does it once the context is ready.
    if (this.repairing) return;
    try {
      this.renewSession();
    } catch (error) {
      this.fail(new MicFailure(reason, { cause: error }));
    }
  };

  private heard(): string {
    return this.sessions.map((session) => session.text).filter(Boolean).join(" ");
  }

  // --------------------------------------------------------------- closing

  /** The words so far become text the person edits; the last ones are added when they arrive. */
  fold(): void {
    if (this.folded) return;
    this.folded = this.heard();
    set({ written: join(state.written, this.folded), live: "" });
  }

  /** Close the microphone and wait for the last words; whether they all arrived. */
  finish(by: EndedBy): Promise<boolean> {
    if (!this.closingSince) {
      set({ phase: "closing" });
      // The keyboard comes up now, and its own dictation needs the microphone.
      if (by === "edited") letMicrophoneGo();
      this.closingSince = this.lastWords().then((complete) => {
        this.end(by);
        return complete;
      });
    }
    return this.closingSince;
  }

  private async lastWords(): Promise<boolean> {
    const closedAt = performance.now();
    // Silence goes on being sent, so the service ends the sentence by itself.
    this.detach();
    this.stream = null;
    if (!hasSound(this.packets)) return true;
    while (!this.over) {
      const now = performance.now();
      const covered = this.session?.coveredAt ?? 0;
      if (!covered) {
        if (now - closedAt > LAST_WORDS_SENT_MS) { this.fail(new MicFailure("network")); return false; }
      } else {
        const since = Math.max(closedAt, covered);
        const heardAt = Math.max(...this.sessions.map((session) => session.heardAt));
        const writing = this.sessions.some((session) => session.writing);
        // The sentence ended after the last sound of a voice: nothing is missing.
        if (!writing && heardAt > this.voiceAt && heardAt > covered && now - this.voiceAt > 500) return true;
        if (now - Math.max(since, heardAt) > LAST_WORDS_QUIET_MS || now - since > LAST_WORDS_MAX_MS) return true;
      }
      await wait(80);
    }
    return state.error === null;
  }

  private fail(error: MicFailure): void {
    // What a dictation that is over still reports is the noise of its own closing.
    if (this.over) return;
    console.warn("Dictation failed.", error, this.lastCause);
    if (this.voiceAt && this.session && !this.session.coveredAt && !this.session.turns.size) {
      const { from } = this.session;
      unwritten = { at: performance.now(), packets: this.packets.filter((packet) => packet.at >= from) };
    }
    this.end("failed", error.reason);
    set({ error: error.reason });
    // The keyboard's own dictation needs the microphone and the sound for itself.
    letMicrophoneGo();
    restSound();
  }

  /** Back on the page: iOS pauses the sound, and may take the microphone, while it is away. */
  private readonly onVisible = (): void => {
    if (this.over || document.visibilityState !== "visible") return;
    this.since = this.attachedAt = this.watchedAt = performance.now();
    this.mutedAt = 0;
    this.resume();
  };

  /** Microphone off now, call hung up; what was heard is kept as text. */
  end(by: EndedBy, error: MicError | null = null): void {
    if (this.over) return;
    this.over = true;
    if (current === this) current = null;
    this.trace.ended(by, error, this.lastCause);
    window.clearInterval(this.watch);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.detach();
    this.stream = null;
    this.sessions.forEach((session) => session.close());
    if (this.audio) void releaseRealtimeAudio(this.audio);
    prepareAudio();
    audioSession("auto");
    set({ phase: "off", live: "", written: this.withHeard(state.written) });
  }

  private withHeard(written: string): string {
    const heard = this.heard();
    // Untouched since it was folded: the final transcript replaces it whole.
    if (written.endsWith(this.folded)) return join(written.slice(0, written.length - this.folded.length), heard);
    if (heard.startsWith(this.folded)) return join(written, heard.slice(this.folded.length));
    return written;
  }
}

let current: Dictation | null = null;

function yieldToCall(): void {
  if (!current || !inCall()) return;
  current.end("call", "in_call");
  set({ error: "in_call" });
}
useEventStore.subscribe(yieldToCall);
useHomeStore.subscribe(yieldToCall);

/** Opens the microphone, from a gesture; what is said is added to the text. */
export function startListening(by: OpenedBy): void {
  // Asked again while the browser waits for a permission nobody sees: from the start.
  if (current && state.phase === "asking") {
    current.end("left");
    letMicrophoneGo();
  }
  if (current) return;
  if (inCall()) { audioSession("auto"); set({ error: "in_call" }); return; }
  try {
    current = new Dictation(by);
  } catch (error) {
    console.warn("Dictation failed.", error);
    audioSession("auto");
    set({ error: error instanceof MicFailure ? error.reason : "unavailable" });
    return;
  }
  set({ phase: "opening", error: null, live: "" });
  current.start();
}

/** Closes the microphone at once; the text heard so far stays. */
export function stopListening(): void {
  current?.end("left");
  if (state.error) set({ error: null });
}

/** Closes the microphone once its last words are written; false when some may be missing. */
export function finishListening(): Promise<boolean> {
  return current ? current.finish("sent") : Promise.resolve(true);
}

/** The person corrects the text: the microphone closes, its last words still arrive. */
export function editText(): void {
  if (!current) return;
  current.fold();
  // Then the keyboard, whose own dictation needs the sound for itself.
  void current.finish("edited").then(() => { if (!current) restSound(); });
}

export function micLevel(): number {
  return current?.level() ?? 0;
}
