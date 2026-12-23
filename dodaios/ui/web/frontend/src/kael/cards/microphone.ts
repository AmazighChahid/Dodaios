/**
 * The microphone of the card screen, kept open from the tap that opens the
 * cards until they close.
 *
 * Opening it takes an iPhone from half a second to two seconds, more when it
 * asks the person, and a swipe is no gesture it accepts for that. So it is
 * asked for once, in that tap, and held silent: the track is disabled and
 * nothing is connected to it. Only the person's own card (`dictation.ts`) and
 * a conversation (`call.ts`) make it hear. The audio context the next opening
 * runs on is prepared here too.
 *
 * A conversation takes it over (`microphoneToCall`) and lets go of it when it
 * ends: once hung up, the microphone is off for good, and the sound of a car
 * goes back from its hands-free mode to the music.
 */
import { audioSession, holdSessionForMicrophone } from "@/kael/reader/replyReader";
import { acquireRealtimeAudio, releaseRealtimeAudio, type PreparedRealtimeAudio } from "@/lib/realtimeAudioPreparation";
import { errorName, MicTrace } from "./micTrace";

/** The cards are open. */
let wanted = false;
let stream: MediaStream | null = null;
let asked: Promise<MediaStream> | null = null;
/** The newest request: an older one that still answers opens nothing. */
let newest = 0;
/** Without the phone's voice processing: set once that processing gave nothing but zeros. */
let raw = false;
/** The person or the device said no: not asked again without them. */
let refused = false;
let nextAudio: PreparedRealtimeAudio | null = null;

/** Back on the page, how long the system has to give the microphone back by itself. */
const GIVEN_BACK_MS = 800;

function stop(old: MediaStream | null): void {
  old?.getTracks().forEach((track) => track.stop());
}

function usable(held: MediaStream | null): held is MediaStream {
  const track = held?.getAudioTracks()[0];
  return track !== undefined && track.readyState === "live" && !track.muted;
}

/** Whether the microphone is held and gives sound as soon as it may. */
export function microphoneReady(): boolean {
  return usable(stream);
}

export function voiceProcessingOff(): boolean {
  return raw;
}

/** The processing the phone does on a voice can be what gives zeros: the next request goes without, or with it again. */
export function switchVoiceProcessing(): void {
  raw = !raw;
}

/** Lets the held microphone hear, or silences it. */
export function hear(held: MediaStream | null, on: boolean): void {
  held?.getAudioTracks().forEach((track) => { track.enabled = on; });
}

/** For a conversation: the held microphone, its own to stop; null when it has to ask for one. */
export function microphoneForCall(): Promise<MediaStream> | null {
  if (raw || !usable(stream)) return null;
  const copy = stream.clone();
  hear(copy, true);
  return Promise.resolve(copy);
}

/** A conversation starts: what is held stays for it, and nothing opens the microphone again behind it. */
export function microphoneToCall(): void {
  wanted = false;
  document.removeEventListener("visibilitychange", onVisible);
  const audio = nextAudio;
  nextAudio = null;
  if (audio) void releaseRealtimeAudio(audio);
}

function ask(auto: boolean): Promise<MediaStream> {
  newest += 1;
  const mine = newest;
  stop(stream);
  stream = null;
  // Said outright, iOS keeps the device's sound on for it instead of guessing
  // from what plays; a page on "playback" gets no microphone.
  holdSessionForMicrophone(true);
  if (auto) audioSession("auto", true);
  const request = (async () => {
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: { ideal: 1 }, echoCancellation: !raw, noiseSuppression: !raw, autoGainControl: !raw },
      });
      if (mine !== newest) {
        stop(next);
        throw new DOMException("A newer request replaced this one.", "AbortError");
      }
      hear(next, false);
      stream = next;
      refused = false;
      next.getAudioTracks()[0]?.addEventListener("ended", () => { if (stream === next) keep(); });
      prepareAudio();
      return next;
    } catch (error) {
      if (mine === newest) {
        refused = errorName(error) === "NotAllowedError";
        holdSessionForMicrophone(false);
      }
      throw error;
    } finally {
      if (mine === newest) asked = null;
    }
  })();
  asked = request;
  return request;
}

/**
 * The microphone: the one held, the one being opened, or a new one. `fresh`
 * asks again whatever there is; `auto` leaves the page's sound to the system.
 */
export function openMicrophone({ fresh = false, auto = false } = {}): Promise<MediaStream> {
  if (!fresh && asked) return asked;
  if (!fresh && usable(stream)) return Promise.resolve(stream);
  return ask(auto);
}

/** Holds the microphone while the cards are open. A failure here is told when the person wants to speak. */
export function reserveMicrophone(): void {
  if (!wanted) {
    wanted = true;
    document.addEventListener("visibilitychange", onVisible);
  }
  if (refused || asked || usable(stream) || !navigator.mediaDevices?.getUserMedia) return;
  const trace = new MicTrace("cards");
  const step = trace.step("reserve", raw);
  ask(false).then(
    () => { step.mic = trace.now(); trace.reserved(); },
    (error: unknown) => {
      if (errorName(error) === "AbortError") return;
      console.info("The microphone could not be reserved.", error);
      step.error = errorName(error);
      trace.ended("failed", null, step.error);
    },
  );
}

/** The system took it away: held again, unless the page is hidden or the keyboard has it. */
function keep(): void {
  if (wanted && stream && document.visibilityState === "visible") reserveMicrophone();
}

/** iOS mutes the microphone of a hidden page, and does not always give it back. */
function onVisible(): void {
  if (document.visibilityState === "visible") window.setTimeout(keep, GIVEN_BACK_MS);
}

/** Lets go of the microphone now: the keyboard's own dictation needs it for itself. */
export function letMicrophoneGo(): void {
  newest += 1;
  asked = null;
  stop(stream);
  stream = null;
  // Running, even silent, it would hold the device's sound.
  const audio = nextAudio;
  nextAudio = null;
  if (audio) void releaseRealtimeAudio(audio);
  holdSessionForMicrophone(false);
}

/** The cards close: nothing stays open. */
export function closeMicrophone(): void {
  wanted = false;
  refused = false;
  document.removeEventListener("visibilitychange", onVisible);
  letMicrophoneGo();
}

/** Has the context of the next opening loaded and running; a page that captures needs no gesture for it. */
export function prepareAudio(): void {
  if (!wanted || !usable(stream)) return;
  try {
    const audio = nextAudio ?? acquireRealtimeAudio();
    nextAudio = audio;
    audio.loaded.catch((error: unknown) => {
      console.info("The audio of the next opening could not be prepared.", error);
      if (nextAudio !== audio) return;
      nextAudio = null;
      void releaseRealtimeAudio(audio);
    });
    if (audio.context.state !== "running") {
      audio.context.resume().catch((error: unknown) => console.info("The prepared audio does not run yet.", error));
    }
  } catch (error) {
    // The opening itself makes one, and says so if it cannot.
    console.info("The audio of the next opening could not be prepared.", error);
  }
}

/** The prepared context, or a new one; it belongs to the caller, who releases it. */
export function takeAudio(): PreparedRealtimeAudio {
  const ready = nextAudio;
  nextAudio = null;
  if (ready && ready.context.state !== "closed") return ready;
  if (ready) void releaseRealtimeAudio(ready);
  return acquireRealtimeAudio();
}
