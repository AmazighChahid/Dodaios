/**
 * The conversation of the voice cards: the app's own live call, on the screen
 * the composer's Live button opens (`CallCard.tsx`). What the person asks for in it is posted as their message in the chat
 * and carried out there (`kael/src/dodaios_kael/livechat`), so hanging up, or
 * losing the network, stops none of it.
 *
 * Only the way in and out is here: the call itself is the shipped one, held by
 * this browser (`BrowserRealtimeControl`) or by the app on a computer.
 */
import { create } from "zustand";

import { isVoiceActive } from "@/components/agentic/useVoiceCall";
import { inCall, stopReading } from "@/kael/reader/replyReader";
import { holdQuietTopics, useTopicThreadStore } from "@/kael/topics/topicThread";
import { useTopicsStore } from "@/kael/topics/topicsStore";
import { bindVoiceChat } from "@/lib/agentChatApi";
import { browserVoiceCallLive, startBrowserVoiceCall, stopBrowserVoiceCall } from "@/lib/browserVoiceCall";
import { realtimeStartFailure } from "@/lib/realtimeAudioStartup";
import { requestVoiceCall, requestVoiceHangup } from "@/lib/voiceApi";
import { readVoiceInputLevel } from "@/lib/voiceInputLevel";
import type { AgentChatStoreHook } from "@/store/agentChat";
import { useEventStore, type VoiceState } from "@/store/events";
import { useHomeStore } from "@/store/home";
import { setCallLine } from "./callLine";
import { browserHoldsCall, forgetHost, knownHost, voiceModeKnown } from "./callHost";
import { micReason, stopListening, type MicError } from "./dictation";
import { hearingCopy, letMicrophoneGo, microphoneReady, microphoneToCall, openMicrophone, voiceProcessingOff } from "./microphone";
import { errorName, MicTrace, type EndedBy, type MicStep } from "./micTrace";
import { forgetSounds, tapSound } from "./sound";

export type CallPhase = "off" | "opening" | "live" | "failed";
/** Why the call is not there: the keys of `kael.cards.call.error` in the locales. */
export type CallError = Extract<MicError, "refused" | "missing" | "busy" | "no_answer" | "in_call" | "sign_in" | "not_offered" | "limit" | "network" | "unavailable">;

interface CallState {
  phase: CallPhase;
  error: CallError | null;
  /** The browser waits for the person's permission. */
  asking: boolean;
  /** The microphone is recorded already: what is said now is heard once the call is open. */
  heard: boolean;
  /** The selected topic everything asked goes to; "" without one. */
  topic: string;
  /** When it was started, by this device's clock. */
  startedMs: number;
}

const OFF: CallState = { phase: "off", error: null, asking: false, heard: false, topic: "", startedMs: 0 };
export const useCallStore = create<CallState>(() => OFF);

/** Past this, a microphone without an answer means that the browser asks the person. */
const ASKING_MS = 1_500;
const PERMISSION_MS = 25_000;
/** The call's own limit for opening is 45 s at most. */
const OPEN_MS = 75_000;
/** Without a network for this long, the call is over. */
const OFFLINE_MS = 8_000;
/** An error without its reason: the reason follows on the app's own connection. */
const REASON_MS = 1_500;
/** A host that takes the call itself: how long until it says so (`useVoiceModeSwitch`). */
const PENDING_MS = 2_500;
const LEVEL_MS = 200;

interface Run {
  chat: AgentChatStoreHook;
  trace: MicTrace;
  step: MicStep;
  /** The call itself was asked for, and has shown a state since. */
  asked: boolean;
  seen: boolean;
  /** It runs in a topic's own chat: the next calls go to the conversation again. */
  bound: boolean;
  cause: CallError | null;
  causeName: string | null;
  timers: number[];
  reason: number;
  /** The newest event of the app before it: a refusal older than that is another call's. */
  before: string;
}
let run: Run | null = null;

/** The chat the calls belong to, told to the app in order: a call right after another must not lose to its goodbye. */
let binding: Promise<unknown> = Promise.resolve();
function bind(sessionId: string | null): Promise<unknown> {
  const next = binding.then(() => bindVoiceChat(sessionId));
  binding = next.catch((error: unknown) => console.info("The app was not told which chat the call belongs to.", error));
  return next;
}

class CallFailure extends Error {
  constructor(readonly reason: CallError, options?: ErrorOptions) {
    super(`The conversation failed: ${reason}`, options);
  }
}

// ----------------------------------------------------------------- reasons

/** The app's own words for each failure of a voice service (`_static_message`, `subscription_auth.py`). */
const SENTENCES: readonly [RegExp, CallError][] = [
  [/allowance is exhausted|rate limited/i, "limit"],
  [/not offered|does not allow/i, "not_offered"],
  [/sign(ed)?[ -]in|reconnect your|login/i, "sign_in"],
  [/could not be reached|connection (was|failed)|connection lost|did not answer|internet/i, "network"],
];
/** The kinds of `VoiceProviderRefused` (`dodaios/speech/provider_refusal.py`). */
const REFUSALS: Readonly<Record<string, CallError>> = {
  plan: "not_offered", key: "sign_in", credit: "limit", busy: "limit", unreachable: "network", rejected: "unavailable",
};

/** What the service refused since the call was asked for, when it said so. */
function refusal(here: Run): CallError | null {
  for (const event of useEventStore.getState().events) {
    if (event.id === here.before) return null;
    if (event.name === "VoiceProviderRefused") return REFUSALS[String((event.payload as { kind?: unknown } | undefined)?.kind ?? "")] ?? null;
  }
  return null;
}

function sentenceReason(message: string): CallError | null {
  return SENTENCES.find(([words]) => words.test(message))?.[1] ?? null;
}

/** The cause of an opening that failed on this device; null when it is the service's to say. */
function localReason(error: unknown): CallError | null {
  if (error instanceof CallFailure) return error.reason;
  if (error instanceof DOMException && error.name !== "TimeoutError") {
    const reason = micReason(error);
    return reason === "refused" || reason === "missing" || reason === "busy" ? reason : null;
  }
  const failure = realtimeStartFailure(error);
  if (failure === "media_failed" || failure === "start_timeout") return "network";
  if (failure) return "unavailable";
  // What `fetch` throws without a connection.
  return error instanceof TypeError ? "network" : null;
}

// ------------------------------------------------------------- in and out

function release(here: Run): void {
  run = null;
  setCallLine(null);
  forgetSounds();
  holdQuietTopics(false);
  here.timers.forEach((timer) => window.clearTimeout(timer));
  window.clearTimeout(here.reason);
  if (here.bound) {
    // Every call binds its chat again before it starts: a failure here is only logged.
    bind(here.chat.getState().activeSessionId).catch(() => undefined);
  }
}

/** Ends the call wherever it is held; what it handed to the chat goes on there. */
function drop(here: Run): void {
  if (!here.asked) return;
  if (!stopBrowserVoiceCall() && inCall()) {
    requestVoiceHangup().catch((error: unknown) => console.warn("The call could not be hung up.", error));
  }
  useHomeStore.getState().setCallPending(false);
}

function fail(here: Run, reason: CallError, cause: string | null): void {
  if (run !== here) return;
  // What was known of the app may be out of date: the next tap asks.
  if (useCallStore.getState().phase === "opening") forgetHost();
  release(here);
  here.trace.ended("failed", reason, here.causeName ?? cause);
  drop(here);
  letMicrophoneGo();
  // It is told on this screen: not a second time in the chat under it.
  useHomeStore.getState().setCallProblem(null);
  useCallStore.setState({ phase: "failed", error: reason, asking: false, heard: false });
}

function end(here: Run, by: EndedBy): void {
  if (run !== here) return;
  release(here);
  here.trace.ended(by, null, null);
  drop(here);
  letMicrophoneGo();
  useCallStore.setState(OFF);
}

/** Follows the shipped call: when it is open, when it is over, why it failed. */
function follow(): void {
  const here = run;
  if (!here?.asked) return;
  const { callProblem, callPending } = useHomeStore.getState();
  const voice = (useEventStore.getState().voiceState ?? "idle") as VoiceState;
  const { phase } = useCallStore.getState();
  if (voice !== "idle" && voice !== "error") here.seen = true;
  if (callProblem || (voice === "error" && here.seen)) {
    const known = here.cause ?? refusal(here) ?? sentenceReason(callProblem?.message ?? "");
    if (known) { fail(here, known, "service"); return; }
    const other = phase === "live" ? "network" : "unavailable";
    here.reason ||= window.setTimeout(() => fail(here, refusal(here) ?? other, "no_reason"), REASON_MS);
    return;
  }
  if (isVoiceActive(voice)) {
    if (phase !== "opening") return;
    here.trace.live();
    useCallStore.setState({ phase: "live", asking: false });
    return;
  }
  // Over: hung up by voice, or by the app. An opening that ends like that never was a call.
  if (voice !== "idle" || callPending || !here.seen || browserVoiceCallLive() || here.reason) return;
  if (phase === "live") end(here, "ended");
  else fail(here, "unavailable", "closed");
}
useEventStore.subscribe(follow);
useHomeStore.subscribe(follow);

let offline = 0;
window.addEventListener("offline", () => {
  window.clearTimeout(offline);
  offline = window.setTimeout(() => { if (run) fail(run, "network", "offline"); }, OFFLINE_MS);
});
window.addEventListener("online", () => window.clearTimeout(offline));

/** The held microphone, or the one the device gives now; asked for in the tap that starts the call. */
async function microphone(here: Run): Promise<MediaStream> {
  here.step.held = microphoneReady();
  if (!navigator.mediaDevices?.getUserMedia) throw new CallFailure("missing");
  let late = 0;
  let held: MediaStream;
  const asking = window.setTimeout(() => { if (run === here) useCallStore.setState({ asking: true }); }, ASKING_MS);
  try {
    held = await Promise.race([
      openMicrophone(),
      new Promise<never>((_, reject) => { late = window.setTimeout(() => reject(new CallFailure("no_answer")), PERMISSION_MS); }),
    ]);
    here.step.mic = here.trace.now();
  } catch (error) {
    // A request nobody answered does not open the microphone later.
    if (run === here) letMicrophoneGo();
    throw error instanceof CallFailure ? error : new CallFailure(localReason(error) ?? "unavailable", { cause: error });
  } finally {
    window.clearTimeout(asking);
    window.clearTimeout(late);
  }
  if (run === here) useCallStore.setState({ asking: false });
  return held;
}

/** Asks for the call: in this browser when the app runs without a microphone of its own, from the app otherwise. */
async function ask(here: Run, browserCall: boolean): Promise<void> {
  const home = useHomeStore.getState();
  home.resetTranscript();
  home.setCallProblem(null);
  home.setCallPending(true);
  here.asked = true;
  if (browserCall) {
    const started = startBrowserVoiceCall() && browserVoiceCallLive();
    home.setCallPending(false);
    if (!started) throw new CallFailure("unavailable");
    return;
  }
  const { armed, reason } = await requestVoiceCall();
  if (!armed) throw new CallFailure(reason === "busy" ? "in_call" : reason === "microphone" ? "refused" : "unavailable");
  here.timers.push(window.setTimeout(() => useHomeStore.getState().setCallPending(false), PENDING_MS));
}

/**
 * Starts the conversation, from a tap: the reading and the dictation stop, what
 * was dictated stays on its card. Everything the call needs is asked for in that
 * tap, side by side; what the person says is kept from the first sound on.
 */
export async function startCall(chat: AgentChatStoreHook): Promise<void> {
  if (run) return;
  microphoneToCall();
  stopReading();
  stopListening();
  const trace = new MicTrace("call");
  const here: Run = {
    chat, trace, step: trace.step("call", false), asked: false, seen: false, bound: false, cause: null, causeName: null, timers: [], reason: 0,
    before: useEventStore.getState().events[0]?.id ?? "",
  };
  // As the cards' own messages: with a topic selected, everything goes straight to it (`topicThread.ts`).
  const { overview } = useTopicsStore.getState();
  const { filter } = useTopicThreadStore.getState();
  const conversation = chat.getState().activeSessionId;
  const topic = filter && overview.session_id && conversation === overview.session_id
    ? overview.topics.find((card) => card.topic_id === filter) : undefined;
  const busy = inCall();
  run = here;
  useCallStore.setState({ ...OFF, phase: "opening", topic: topic?.title ?? "", startedMs: Date.now() });
  if (busy) { fail(here, "in_call", null); return; }
  // The line is the call's, not the phone's: no transcript of a quiet topic comes down meanwhile.
  holdQuietTopics(true);
  const opened = microphone(here);
  const bound = bind(topic?.session_id ?? conversation).catch((error: unknown) => {
    // Without a topic the call goes to the assistant's conversation anyway.
    if (topic) throw error;
  }).then(() => undefined);
  const failedOpening = (error: unknown) => {
    if (run !== here) return;
    console.warn("The conversation could not start.", error);
    fail(here, localReason(error) ?? "unavailable", errorName(error instanceof CallFailure && error.cause ? error.cause : error));
  };
  opened.catch(failedOpening);
  bound.catch(failedOpening);
  setCallLine({
    // Without the phone's voice processing the call would hear itself: it asks for its own.
    microphone: () => (voiceProcessingOff() ? null : opened.then(hearingCopy)),
    ready: () => bound,
    mark: (phase) => {
      trace.mark(phase);
      if (phase !== "first_capture_frame") return;
      trace.opened();
      useCallStore.setState({ heard: true });
    },
    sound: tapSound,
    failed: (error) => {
      here.cause = localReason(error);
      here.causeName = errorName(error);
    },
  });
  here.timers.push(window.setTimeout(() => {
    if (useCallStore.getState().phase === "opening") fail(here, "network", "open_timeout");
  }, OPEN_MS), window.setInterval(() => trace.level(readVoiceInputLevel()), LEVEL_MS));
  here.bound = topic !== undefined;
  try {
    // Known since the page opened, so the call itself starts in the tap; asked only when it is not.
    let browserCall = knownHost();
    if (browserCall === null || (browserCall && !voiceModeKnown())) {
      browserCall = await browserHoldsCall();
      trace.mark("host");
      if (run !== here) return;
    }
    // The app's own microphone hears at once: it has to know the chat, and that the person allows it, before.
    if (!browserCall) await Promise.all([opened, bound]);
    if (run !== here) return;
    trace.mark("asked");
    await ask(here, browserCall);
  } catch (error) {
    failedOpening(error);
  }
}

/** A call that failed leaves nothing behind: the app may report it once more after it was told here. */
function forget(): void {
  useHomeStore.getState().setCallProblem(null);
  useCallStore.setState(OFF);
}

/** The person hangs up, or leaves a call that failed: the microphone is off, the screen stays. */
export function leaveCall(): void {
  if (run) end(run, "hung_up");
  else forget();
}

/** The card screen closes: so does its call. */
export function closeCall(): void {
  if (run) end(run, "left");
  else if (useCallStore.getState().phase !== "off") forget();
}
