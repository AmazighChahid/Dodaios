/**
 * The microphone of the voice cards: what the person says, as text they can correct.
 *
 * The sound goes to GPT-Live over WebRTC and only its transcript comes back
 * (`/ws/kael/listen`, `kael/src/dodaios_kael/ear`). Nothing here sends a
 * message: a pause ends nothing, and the text stays until it is taken.
 *
 * What is said while the session opens is kept by the shipped startup worklet
 * and handed over once it listens, so the person can speak at once.
 */
import { useSyncExternalStore } from "react";

import { inCall, audioSession } from "@/kael/reader/replyReader";
import { mintWsTicket } from "@/lib/ws";
import type { PreparedRealtimeAudio } from "@/lib/realtimeAudioPreparation";
import { acquireRealtimeAudio, releaseRealtimeAudio } from "@/lib/realtimeAudioPreparation";
import { useEventStore } from "@/store/events";
import { useHomeStore } from "@/store/home";

export type MicPhase = "off" | "opening" | "listening" | "closing";
/** Why the microphone is off: the keys of `kael.cards.mic_error` in the locales. */
export type MicError =
  | "refused" | "missing" | "busy" | "lost" | "in_call"
  | "sign_in" | "not_offered" | "limit" | "network" | "unavailable" | "app";

const SERVER_ERRORS: ReadonlySet<string> = new Set<MicError>(["sign_in", "not_offered", "limit", "network", "unavailable"]);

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

function micReason(error: unknown): MicError {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "refused";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "unavailable";
}

const AUDIO_TIMEOUT_MS = 10_000;
const OPEN_TIMEOUT_MS = 60_000;
/** Louder than this is taken for a voice (0..1, after the browser's own gain control). */
const VOICE_LEVEL = 0.015;
/** The microphone is closed: how long the last words are waited for. */
const LAST_WORDS_READY_MS = 20_000;
const LAST_WORDS_QUIET_MS = 1_800;
const LAST_WORDS_MAX_MS = 10_000;

interface Peer {
  createOffer(stream: MediaStream, startEventRequired: boolean): Promise<string | null>;
  applyAnswer(sdp: string): Promise<void>;
  close(): void;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** One opening of the microphone; `end` lets go of all of it, at once and once. */
class Dictation {
  over = false;
  private readonly audio: PreparedRealtimeAudio;
  private readonly running: Promise<void>;
  private readonly mic: Promise<MediaStream>;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Float32Array<ArrayBuffer> | null = null;
  private opening: AudioWorkletNode | null = null;
  private peer: Peer | null = null;
  private socket: WebSocket | null = null;
  private timers: number[] = [];
  private readonly turns = new Map<string, { text: string; final: boolean }>();
  /** The part of `heard()` already moved into `written` (the person is editing it). */
  private folded = "";
  private readyAt = 0;
  private voiceAt = 0;
  private heardAt = 0;
  private closingSince: Promise<boolean> | null = null;

  /** Runs inside the gesture: the browser asks for the microphone from there. */
  constructor() {
    // A page that says it plays media cannot open the microphone on iOS.
    audioSession("auto");
    if (!navigator.mediaDevices?.getUserMedia) throw new MicFailure("missing");
    this.audio = acquireRealtimeAudio();
    this.running = this.audio.context.resume();
    this.running.catch(() => undefined); // Reported by `start`, which awaits it.
    this.mic = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    // A permission given after the card was left opens nothing.
    this.mic.then((stream) => { if (this.over) stream.getTracks().forEach((track) => track.stop()); }, () => undefined);
    document.addEventListener("visibilitychange", this.onVisible);
  }

  async start(): Promise<void> {
    try {
      const { context } = this.audio;
      this.stream = await this.mic.catch((error: unknown) => { throw new MicFailure(micReason(error), { cause: error }); });
      if (this.over) return;
      await Promise.race([
        Promise.all([this.audio.loaded, this.running]),
        wait(AUDIO_TIMEOUT_MS).then(() => { throw new MicFailure("unavailable"); }),
      ]);
      if (this.over) return;
      const out = this.connect(context, this.stream);
      if (!this.closingSince) set({ phase: "listening" });
      const [{ RealtimeWebRtcTransport }, ticket] = await Promise.all([import("@/lib/realtimeAudio"), mintWsTicket()]);
      if (this.over) return;
      const peer: Peer = new RealtimeWebRtcTransport();
      this.peer = peer;
      const offer = await peer.createOffer(out, false);
      if (this.over) return;
      if (!offer) throw new MicFailure("unavailable");
      this.open(offer, ticket);
    } catch (error) {
      this.fail(error);
    }
  }

  private connect(context: AudioContext, stream: MediaStream): MediaStream {
    for (const track of stream.getAudioTracks()) {
      track.onended = () => { if (!this.closingSince) this.fail(new MicFailure("lost")); };
    }
    this.source = context.createMediaStreamSource(stream);
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024;
    this.samples = new Float32Array(this.analyser.fftSize);
    this.opening = new AudioWorkletNode(context, "pcm-startup");
    this.opening.port.onmessage = (event: MessageEvent<{ type?: string; message?: string }>) => {
      // It keeps thirty seconds; a session still not open by then will not be.
      if (event.data.type === "error") this.fail(new MicFailure("network", { cause: event.data.message }));
    };
    const out = context.createMediaStreamDestination();
    this.source.connect(this.analyser).connect(this.opening).connect(out);
    this.timers.push(window.setInterval(() => { if (this.level() > VOICE_LEVEL) this.voiceAt = performance.now(); }, 80));
    return out.stream;
  }

  /** How loud the microphone is now, 0..1. */
  level(): number {
    if (!this.analyser || !this.samples) return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    return Math.sqrt(sum / this.samples.length);
  }

  private open(offer: string, ticket: string | null): void {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const query = ticket ? `?ticket=${encodeURIComponent(ticket)}` : "";
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws/kael/listen${query}`);
    this.socket = socket;
    let opened = false;
    this.timers.push(window.setTimeout(() => { if (!this.readyAt) this.fail(new MicFailure("network")); }, OPEN_TIMEOUT_MS));
    socket.onopen = () => {
      opened = true;
      socket.send(JSON.stringify({ type: "listen", offer_sdp: offer }));
    };
    socket.onmessage = (event: MessageEvent<string>) => {
      if (this.over) return;
      try {
        this.onMessage(JSON.parse(event.data));
      } catch (error) {
        this.fail(error);
      }
    };
    // Refused at the door: an app started before this route was installed has none.
    socket.onclose = () => this.fail(new MicFailure(opened ? "network" : "app"));
  }

  private onMessage(message: { type?: string; sdp?: string; reason?: string; turn?: string; text?: string; final?: boolean }): void {
    if (message.type === "answer" && message.sdp) {
      this.peer?.applyAnswer(message.sdp).then(
        () => { if (!this.over) this.socket?.send(JSON.stringify({ type: "connected" })); },
        (error: unknown) => this.fail(new MicFailure("network", { cause: error })),
      );
    } else if (message.type === "ready") {
      this.readyAt = performance.now();
      this.opening?.port.postMessage({ type: "start" });
    } else if (message.type === "heard" && message.turn) {
      const before = this.turns.get(message.turn);
      this.turns.set(message.turn, { text: message.text || before?.text || "", final: message.final === true });
      this.heardAt = performance.now();
      // While the text is being edited, the last words join it at the end (`end`).
      if (!this.folded) set({ live: this.heard() });
    } else if (message.type === "error") {
      const reason = message.reason ?? "";
      this.fail(new MicFailure(SERVER_ERRORS.has(reason) ? (reason as MicError) : "unavailable"));
    }
  }

  private heard(): string {
    return [...this.turns.values()].map((turn) => turn.text).filter(Boolean).join(" ");
  }

  /** The words so far become text the person edits; the last ones are added when they arrive. */
  fold(): void {
    if (this.folded) return;
    this.folded = this.heard();
    set({ written: join(state.written, this.folded), live: "" });
  }

  /** Close the microphone and wait for the last words; whether they all arrived. */
  finish(): Promise<boolean> {
    this.closingSince ??= this.lastWords().then((complete) => {
      this.end();
      return complete;
    });
    return this.closingSince;
  }

  private async lastWords(): Promise<boolean> {
    set({ phase: "closing" });
    const closedAt = performance.now();
    // Silence goes on being sent, so the service ends the sentence by itself.
    this.source?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    if (!this.voiceAt && !this.heardAt) return true;
    while (!this.over) {
      const now = performance.now();
      if (!this.readyAt) {
        if (now - closedAt > LAST_WORDS_READY_MS) { this.fail(new MicFailure("network")); return false; }
      } else {
        const since = Math.max(closedAt, this.readyAt);
        const open = [...this.turns.values()].some((turn) => !turn.final);
        // The sentence ended after the last sound of a voice: nothing is missing.
        if (!open && this.heardAt > this.voiceAt && this.heardAt > this.readyAt && now - this.voiceAt > 500) return true;
        if (now - Math.max(since, this.heardAt) > LAST_WORDS_QUIET_MS || now - since > LAST_WORDS_MAX_MS) return true;
      }
      await wait(80);
    }
    return state.error === null;
  }

  private fail(error: unknown): void {
    // What a dictation that is over still reports is the noise of its own closing.
    if (this.over) return;
    console.warn("Dictation failed.", error);
    this.end();
    set({ error: error instanceof MicFailure ? error.reason : "unavailable" });
  }

  /** Back on the page: iOS pauses the sound, and may take the microphone, while it is away. */
  private readonly onVisible = (): void => {
    if (this.over || document.visibilityState !== "visible") return;
    if (this.audio.context.state !== "running") {
      this.audio.context.resume().catch((error: unknown) => this.fail(new MicFailure("lost", { cause: error })));
    }
  };

  /** Microphone off now, call hung up; what was heard is kept as text. */
  end(): void {
    if (this.over) return;
    this.over = true;
    if (current === this) current = null;
    document.removeEventListener("visibilitychange", this.onVisible);
    this.timers.forEach((timer) => { window.clearInterval(timer); window.clearTimeout(timer); });
    this.stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
    this.source?.disconnect();
    this.opening?.disconnect();
    this.socket?.close();
    this.peer?.close();
    void releaseRealtimeAudio(this.audio);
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
  current.end();
  set({ error: "in_call" });
}
useEventStore.subscribe(yieldToCall);
useHomeStore.subscribe(yieldToCall);

/** Opens the microphone, from a gesture; what is said is added to the text. */
export function startListening(): void {
  if (current) return;
  if (inCall()) { set({ error: "in_call" }); return; }
  try {
    current = new Dictation();
  } catch (error) {
    console.warn("Dictation failed.", error);
    set({ error: error instanceof MicFailure ? error.reason : "unavailable" });
    return;
  }
  set({ phase: "opening", error: null, live: "" });
  void current.start();
}

/** Closes the microphone at once; the text heard so far stays. */
export function stopListening(): void {
  current?.end();
  if (state.error) set({ error: null });
}

/** Closes the microphone once its last words are written; false when some may be missing. */
export function finishListening(): Promise<boolean> {
  return current ? current.finish() : Promise.resolve(true);
}

/** The person corrects the text: the microphone closes, its last words still arrive. */
export function editText(): void {
  current?.fold();
  void finishListening();
}

export function micLevel(): number {
  return current?.level() ?? 0;
}
