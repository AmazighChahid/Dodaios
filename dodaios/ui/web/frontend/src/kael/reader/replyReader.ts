/**
 * GPT-Live reads a reply aloud, word for word, on the device in hand.
 *
 * The voice is the one of the app's live calls (the ChatGPT subscription and
 * the voice chosen in Settings), but nothing here is a call: the microphone is
 * never opened, nothing is written into the chat, and the model only says the
 * text it is given (`kael/src/dodaios_kael/reader`). One reading at a time:
 * starting another stops the first.
 *
 * A reading: the tap unlocks the sound, the browser makes a WebRTC offer with
 * a silent track (the service takes no session without one), the backend
 * opens the session and sends the voice back over the same socket as 24 kHz
 * PCM, scheduled here one buffer after the other. Closing the socket hangs up.
 *
 * No UI in this module: `ReplyReaderButton` draws it in the chat, and any
 * other screen can call `startReading` / `stopReading` and read `useReading`.
 */
import { useSyncExternalStore } from "react";

import { stopReadAloud } from "@/lib/readAloud";
import { mintWsTicket } from "@/lib/ws";
import { useEventStore } from "@/store/events";
import { useHomeStore } from "@/store/home";
import { spokenWords } from "./replyText";

export type ReadingPhase = "loading" | "reading" | "error";
/** Why a reading failed: the keys of `kael.reader.error` in the locales. */
export type ReadingError =
  | "sign_in" | "not_offered" | "limit" | "network" | "unavailable"
  | "sound" | "in_call" | "no_text" | "app";

const SERVER_ERRORS: ReadonlySet<string> = new Set<ReadingError>(["sign_in", "not_offered", "limit", "network", "unavailable"]);

export interface ReadingState {
  /** The reply being read (the caller's key), or null when nothing reads. */
  id: string | null;
  phase: ReadingPhase | null;
  error: ReadingError | null;
}

const IDLE: ReadingState = { id: null, phase: null, error: null };
let state: ReadingState = IDLE;
const listeners = new Set<() => void>();

function set(next: ReadingState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The reading of one reply: idle unless that reply is the one being read. */
export function useReading(id: string): ReadingState {
  const current = useSyncExternalStore(subscribe, () => state);
  return current.id === id ? current : IDLE;
}

class ReadingFailure extends Error {
  constructor(readonly reason: ReadingError, options?: ErrorOptions) {
    super(`Reading failed: ${reason}`, options);
  }
}

// ------------------------------------------------------------------ sound

/** The rate of the voice's PCM; the context runs at it, so no buffer is resampled on its own. */
const RATE = 24_000;
/** Kept in hand before playing, at the start and after a gap: the network is not that even. */
const LEAD_S = 0.25;
/** Opening the session, at worst (the backend's own budget is a minute). */
const OPEN_TIMEOUT_MS = 60_000;
const SOUND_TIMEOUT_MS = 2_500;

type AudioSessionType = "auto" | "playback" | "play-and-record";

/**
 * iOS mutes Web Audio while the ring switch is on silent, unless the page
 * says it plays media. "auto" again afterwards: a page left on "playback"
 * cannot open the microphone, which a call needs. "play-and-record" while the
 * voice cards hold the microphone, whatever a reading asks for (unless
 * `even`). Safari only.
 */
export function audioSession(type: AudioSessionType, even = false): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  const next = heldForMicrophone && !even ? "play-and-record" : type;
  if (session && session.type !== next) session.type = next;
}

/** The voice cards hold the microphone (`cards/microphone.ts`). */
let heldForMicrophone = false;

/**
 * While the microphone is held, a reading keeps the page's sound as it is: on
 * "playback" iOS would close it. The ring switch does not mute that sound either.
 */
export function holdSessionForMicrophone(held: boolean): void {
  heldForMicrophone = held;
  audioSession(held ? "play-and-record" : current ? "playback" : "auto");
}

/** One context for the page: once a tap has unlocked it, it may sound again without another. */
let context: AudioContext | null = null;

function unlockedContext(): AudioContext {
  if (!context || context.state === "closed") context = new AudioContext({ sampleRate: RATE });
  return context;
}

/**
 * Called inside a tap, for a reading that starts later without one: a reply
 * that arrives minutes after the tap is still allowed to sound. With the
 * microphone open the page must not say it plays media, or iOS closes it.
 */
export function unlockSound(micOpen = false): void {
  if (!micOpen) audioSession("playback");
  try {
    unlockedContext().resume().catch((error: unknown) => console.info("The sound could not be started.", error));
  } catch (error) {
    // The reading itself says so, with a button that tries again.
    console.info("The sound could not be prepared.", error);
  }
}

/** Lets go of a sound that was unlocked and is not reading anything. */
export function restSound(): void {
  if (current) return;
  audioSession("auto");
  if (context?.state === "running") {
    context.suspend().catch((error: unknown) => console.info("The audio context could not rest.", error));
  }
}

async function soundRuns(ctx: AudioContext, resumed: Promise<void>): Promise<void> {
  await Promise.race([
    resumed.catch((error: unknown) => console.info("The sound could not be started.", error)),
    new Promise((resolve) => window.setTimeout(resolve, SOUND_TIMEOUT_MS)),
  ]);
  if (ctx.state === "running") return;
  // The next tap starts from a new context: this one may never run again.
  if (context === ctx) context = null;
  void ctx.close().catch((error: unknown) => console.info("The silent audio context could not be closed.", error));
  throw new ReadingFailure("sound");
}

// ---------------------------------------------------------------- reading

interface Peer {
  createOffer(stream: MediaStream, startEventRequired: boolean): Promise<string | null>;
  applyAnswer(sdp: string): Promise<void>;
  close(): void;
}

/** Everything one reading holds; `end` lets go of all of it, at once and once. */
class Reading {
  over = false;
  private peer: Peer | null = null;
  private socket: WebSocket | null = null;
  private silence: { source: OscillatorNode; out: MediaStreamAudioDestinationNode } | null = null;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private playAt = 0;
  private complete = false;
  private wakeLock: { release(): Promise<void> } | null = null;
  private readonly ctx: AudioContext;
  private readonly resumed: Promise<void>;

  /** Runs inside the tap: sound is only allowed from there. */
  constructor(readonly id: string, private readonly text: string) {
    audioSession("playback");
    try {
      this.ctx = unlockedContext();
      this.resumed = this.ctx.resume();
    } catch (error) {
      audioSession("auto");
      throw new ReadingFailure("sound", { cause: error });
    }
    document.addEventListener("visibilitychange", this.onVisible);
  }

  async start(): Promise<void> {
    try {
      // Before the session opens: no allowance is spent on a voice nobody can hear.
      await soundRuns(this.ctx, this.resumed);
      if (this.over) return;
      void this.keepAwake();
      const [{ RealtimeWebRtcTransport }, ticket] = await Promise.all([import("@/lib/realtimeAudio"), mintWsTicket()]);
      if (this.over) return;
      const peer: Peer = new RealtimeWebRtcTransport();
      this.peer = peer;
      const offer = await peer.createOffer(this.silentTrack(), false);
      if (this.over) return;
      if (!offer) throw new ReadingFailure("unavailable");
      this.open(offer, ticket);
    } catch (error) {
      this.fail(error);
    }
  }

  /** A track that carries silence: the session needs an audio input, not a microphone. */
  private silentTrack(): MediaStream {
    const out = this.ctx.createMediaStreamDestination();
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    const source = this.ctx.createOscillator();
    source.connect(mute).connect(out);
    source.start();
    this.silence = { source, out };
    return out.stream;
  }

  private open(offer: string, ticket: string | null): void {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const query = ticket ? `?ticket=${encodeURIComponent(ticket)}` : "";
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws/kael/read-aloud${query}`);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    let opened = false;
    const timeout = window.setTimeout(() => {
      if (!this.over && state.phase === "loading") this.fail(new ReadingFailure("network"));
    }, OPEN_TIMEOUT_MS);
    socket.onopen = () => {
      opened = true;
      socket.send(JSON.stringify({ type: "read", text: this.text, offer_sdp: offer }));
    };
    socket.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      if (this.over) return;
      try {
        if (typeof event.data === "string") this.onControl(JSON.parse(event.data));
        else this.play(event.data);
      } catch (error) {
        this.fail(error);
      }
    };
    socket.onclose = () => {
      window.clearTimeout(timeout);
      if (this.over || this.complete) return;
      // Refused at the door: an app started before this route was installed has none.
      this.fail(new ReadingFailure(opened ? "network" : "app"));
    };
  }

  private onControl(message: { type?: string; sdp?: string; reason?: string }): void {
    if (message.type === "answer" && message.sdp) {
      this.peer?.applyAnswer(message.sdp).then(
        () => { if (!this.over) this.socket?.send(JSON.stringify({ type: "connected" })); },
        (error: unknown) => this.fail(new ReadingFailure("network", { cause: error })),
      );
    } else if (message.type === "error") {
      const reason = message.reason ?? "";
      this.fail(new ReadingFailure(SERVER_ERRORS.has(reason) ? (reason as ReadingError) : "unavailable"));
    } else if (message.type === "done") {
      this.complete = true;
      // The voice has all arrived; what is scheduled still has to be heard.
      this.finishWhenHeard();
    }
  }

  private play(pcm: ArrayBuffer): void {
    const samples = new Int16Array(pcm);
    if (!samples.length) return;
    const buffer = this.ctx.createBuffer(1, samples.length, RATE);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index++) channel[index] = samples[index] / 32768;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    const now = this.ctx.currentTime;
    if (this.playAt < now) this.playAt = now + LEAD_S;
    source.start(this.playAt);
    this.playAt += buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      this.finishWhenHeard();
    };
    if (state.id === this.id && state.phase === "loading") set({ id: this.id, phase: "reading", error: null });
  }

  private finishWhenHeard(): void {
    if (this.over || !this.complete || this.sources.size) return;
    this.end();
    set(IDLE);
  }

  private fail(error: unknown): void {
    // What a reading that is over still reports is the noise of its own closing.
    if (this.over) return;
    console.warn("Reading aloud failed.", error);
    this.end();
    set({ id: this.id, phase: "error", error: error instanceof ReadingFailure ? error.reason : "unavailable" });
  }

  /** The phone sleeps after a minute without a touch, and a page asleep is silent. */
  private async keepAwake(): Promise<void> {
    if (!navigator.wakeLock || document.visibilityState !== "visible") return;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (this.over) await lock.release();
      else this.wakeLock = lock;
    } catch (error) {
      // Refused (battery saver): the reading goes on, the screen may sleep.
      console.info("The screen could not be kept awake.", error);
    }
  }

  /** Back on the page: iOS pauses its sound while it is away, and drops the lock. */
  private readonly onVisible = (): void => {
    if (this.over || document.visibilityState !== "visible") return;
    void this.keepAwake();
    if (this.ctx.state !== "running") {
      this.ctx.resume().catch((error: unknown) => console.info("The sound could not go on.", error));
    }
  };

  /**
   * Silence now, then hang up. `forMicrophone`: the microphone opens in the
   * same gesture and sets the page's sound itself; a context going to sleep
   * under it would only move the device's sound around while it opens.
   */
  end(forMicrophone = false): void {
    if (this.over) return;
    this.over = true;
    endedAt = performance.now();
    if (current === this) current = null;
    document.removeEventListener("visibilitychange", this.onVisible);
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.socket?.close();
    this.peer?.close();
    this.silence?.source.stop();
    this.silence?.out.stream.getTracks().forEach((track) => track.stop());
    this.wakeLock?.release().catch((error: unknown) => console.info("The screen lock could not be released.", error));
    if (forMicrophone) return;
    audioSession("auto");
    // Idle, it must not hold the device's sound; the next reading resumes it.
    if (this.ctx.state === "running") {
      this.ctx.suspend().catch((error: unknown) => console.info("The audio context could not rest.", error));
    }
  }
}

let current: Reading | null = null;
let endedAt: number | null = null;

/** How long ago the last reading ended or was cut, in ms; null when nothing was read yet. */
export function sinceReading(): number | null {
  return endedAt === null ? null : Math.round(performance.now() - endedAt);
}

/** Whether a live call is on, or on its way: it owns the sound and the microphone. */
export function inCall(): boolean {
  const { voiceState } = useEventStore.getState();
  return useHomeStore.getState().callPending || (Boolean(voiceState) && voiceState !== "idle" && voiceState !== "error");
}

/** A live call takes the sound and the microphone: a reading leaves at once. */
function yieldToCall(): void {
  if (current && inCall()) stopReading();
}
useEventStore.subscribe(yieldToCall);
useHomeStore.subscribe(yieldToCall);

/** Whether the reply `id` is the one being read (or about to be). */
export function isReading(id: string): boolean {
  return state.id === id && state.phase !== "error";
}

/** Stops whatever is being read, at once; an error shown goes too. */
export function stopReading(): void {
  current?.end();
  if (state !== IDLE) set(IDLE);
}

/** Cuts the reading because the microphone opens now, in the same gesture. */
export function stopReadingForMicrophone(): void {
  current?.end(true);
  if (state !== IDLE) set(IDLE);
}

/**
 * Reads `markdown` aloud as the reply `id`, stopping any other reading. The
 * first one of a page has to come from a tap, or the browser allows no sound.
 */
export function startReading(id: string, markdown: string): void {
  stopReading();
  stopReadAloud();
  const failed = (error: ReadingError) => set({ id, phase: "error", error });
  if (inCall()) { failed("in_call"); return; }
  const text = spokenWords(markdown);
  if (!text) { failed("no_text"); return; }
  try {
    current = new Reading(id, text);
  } catch (error) {
    console.warn("Reading aloud failed.", error);
    failed(error instanceof ReadingFailure ? error.reason : "sound");
    return;
  }
  set({ id, phase: "loading", error: null });
  void current.start();
}
