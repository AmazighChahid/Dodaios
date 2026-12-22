/**
 * One listening session of the voice cards: a GPT-Live call that only hands
 * back what it hears (`/ws/kael/listen`, `kael/src/dodaios_kael/ear`).
 *
 * The microphone is connected to `input`, the shipped startup worklet: it keeps
 * what is said until the session listens, then hands it over. A dictation may
 * go through several sessions (`dictation.ts`), each with its own text.
 */
import { mintWsTicket } from "@/lib/ws";
import { errorName, type MicTrace, type SessionMarks } from "./micTrace";

export type SessionError = "sign_in" | "not_offered" | "limit" | "network" | "unavailable" | "app";
const SERVER_ERRORS: ReadonlySet<string> = new Set<SessionError>(["sign_in", "not_offered", "limit", "network", "unavailable"]);

/** Longer than this without listening, the session is replaced; the worklet keeps thirty seconds. */
const READY_TIMEOUT_MS = 12_000;
/** A session whose microphone moved elsewhere still writes its last words. */
const DRAIN_MS = 3_000;

interface Peer {
  createOffer(stream: MediaStream, startEventRequired: boolean): Promise<string | null>;
  applyAnswer(sdp: string): Promise<void>;
  close(): void;
}

interface Turn { text: string; final: boolean }

export class EarSession {
  readonly input: AudioWorkletNode;
  readonly turns = new Map<string, Turn>();
  /** Takes over what this one had not finished writing. */
  replacedBy: EarSession | null = null;
  closed = false;
  readyAt = 0;
  /** Everything said before this moment has been sent; 0 while some of it waits. */
  coveredAt = 0;
  heardAt = 0;
  finalAt = 0;
  private opened = false;
  private readonly out: MediaStreamAudioDestinationNode;
  private readonly marks: SessionMarks;
  private peer: Peer | null = null;
  private socket: WebSocket | null = null;
  private timers: number[] = [];

  /** `from`: when the first sound it is given was recorded. `carried`: sound from before it existed. */
  constructor(
    context: AudioContext,
    readonly from: number,
    carried: Float32Array<ArrayBuffer> | null,
    private readonly trace: MicTrace,
    private readonly onHeard: () => void,
    private readonly onFail: (session: EarSession, reason: SessionError, cause: string) => void,
  ) {
    this.marks = trace.session();
    this.input = new AudioWorkletNode(context, "pcm-startup");
    this.input.port.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data.type === "input_caught_up") this.coveredAt = performance.now();
      else if (event.data.type === "error") this.fail("network", "startup_buffer");
    };
    this.out = context.createMediaStreamDestination();
    this.input.connect(this.out);
    if (carried) {
      this.marks.carriedMs = Math.round((carried.length / context.sampleRate) * 1000);
      this.input.port.postMessage({ type: "prefix", samples: carried }, [carried.buffer]);
    }
  }

  /** Opens the call, once; not before there is a sound to send, so no allowance goes to a mute microphone. */
  async open(delayMs = 0): Promise<void> {
    if (this.opened || this.closed) return;
    this.opened = true;
    this.marks.asked = this.trace.now();
    this.timers.push(window.setTimeout(() => { if (!this.readyAt) this.fail("network", "ready_timeout"); }, READY_TIMEOUT_MS + delayMs));
    try {
      if (delayMs) await new Promise((resolve) => this.timers.push(window.setTimeout(resolve, delayMs)));
      const [{ RealtimeWebRtcTransport }, ticket] = await Promise.all([import("@/lib/realtimeAudio"), mintWsTicket()]);
      if (this.closed) return;
      const peer: Peer = new RealtimeWebRtcTransport();
      this.peer = peer;
      const offer = await peer.createOffer(this.out.stream, false);
      if (this.closed) return;
      if (!offer) { this.fail("unavailable", "no_offer"); return; }
      this.marks.offer = this.trace.now();
      this.connect(offer, ticket);
    } catch (error) {
      console.warn("The listening session could not open.", error);
      this.fail("network", errorName(error));
    }
  }

  private connect(offer: string, ticket: string | null): void {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const query = ticket ? `?ticket=${encodeURIComponent(ticket)}` : "";
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws/kael/listen${query}`);
    this.socket = socket;
    let opened = false;
    socket.onopen = () => {
      opened = true;
      this.marks.socket = this.trace.now();
      socket.send(JSON.stringify({ type: "listen", offer_sdp: offer }));
    };
    socket.onmessage = (event: MessageEvent<string>) => {
      if (this.closed) return;
      try {
        this.onMessage(JSON.parse(event.data));
      } catch (error) {
        console.warn("The listening session sent something unreadable.", error);
        this.fail("unavailable", errorName(error));
      }
    };
    // Refused at the door while the app answers (it gave a ticket): it was
    // started before this route was installed. Without a ticket, nothing answers.
    socket.onclose = (event) => this.fail(opened || !ticket ? "network" : "app", `socket_${event.code}`);
  }

  private onMessage(message: { type?: string; sdp?: string; reason?: string; turn?: string; text?: string; final?: boolean }): void {
    const now = performance.now();
    if (message.type === "answer" && message.sdp) {
      this.marks.answer = this.trace.now();
      this.peer?.applyAnswer(message.sdp).then(
        () => { if (!this.closed) this.socket?.send(JSON.stringify({ type: "connected" })); },
        (error: unknown) => this.fail("network", errorName(error)),
      );
    } else if (message.type === "ready") {
      this.readyAt = now;
      this.marks.ready = this.trace.now();
      this.input.port.postMessage({ type: "start" });
    } else if (message.type === "heard" && message.turn) {
      this.marks.heard ??= this.trace.now();
      const before = this.turns.get(message.turn);
      this.turns.set(message.turn, { text: message.text || before?.text || "", final: message.final === true });
      this.heardAt = now;
      if (message.final) this.finalAt = now;
      this.onHeard();
    } else if (message.type === "error") {
      const reason = message.reason ?? "";
      this.fail(SERVER_ERRORS.has(reason) ? (reason as SessionError) : "unavailable", "server");
    }
  }

  /** A stretch of speech is still being written. */
  get writing(): boolean {
    return !this.closed && [...this.turns.values()].some((turn) => !turn.final);
  }

  get text(): string {
    // The session that got the same sound writes it again: all of it, or only
    // the unfinished end when this one had been sent everything.
    const again = this.replacedBy !== null && this.replacedBy.turns.size > 0;
    if (again && !this.coveredAt) return "";
    return [...this.turns.values()].filter((turn) => turn.final || !again).map((turn) => turn.text).filter(Boolean).join(" ");
  }

  private fail(reason: SessionError, cause: string): void {
    if (this.closed) return;
    this.marks.error = `${reason}:${cause}`;
    this.close();
    this.onFail(this, reason, cause);
  }

  /** No more sound comes; what is on its way is still written. */
  drain(): void {
    this.input.disconnect();
    this.timers.push(window.setTimeout(() => this.close(), DRAIN_MS));
  }

  /** Hangs up; its text stays. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.timers.forEach((timer) => window.clearTimeout(timer));
    this.input.port.onmessage = null;
    this.input.disconnect();
    this.socket?.close();
    this.peer?.close();
  }
}
