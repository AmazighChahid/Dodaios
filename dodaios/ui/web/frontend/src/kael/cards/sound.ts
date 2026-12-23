/**
 * The sound of a conversation as bars: the person's microphone and the
 * assistant's voice, measured on the call's own audio (`callSound` in
 * `callLine.ts`). Nothing is recorded; each read is the spectrum of that moment.
 */
import { readVoiceInputLevel } from "@/lib/voiceInputLevel";
import { voiceOutputLevelRef } from "@/lib/voiceOutputLevel";

export type Speaker = "me" | "kael";

interface Tap {
  node: AudioNode;
  analyser: AnalyserNode;
  sink: GainNode;
  bins: Uint8Array<ArrayBuffer>;
}

const taps = new Map<Speaker, Tap>();

/** Where a voice is, in Hz. */
const LOWEST = 90;
const HIGHEST = 6_000;
/** Below this level the room is heard, not a voice; from the second on, a voice for sure. */
const QUIET = 0.05;
const VOICE = 0.22;
/** Without the sound itself (the app holds the call), how far apart two bars are in time. */
const HISTORY_STEP_MS = 45;

/** Measures `node`, one source per speaker: a newer one replaces it. */
export function tapSound(who: Speaker, node: AudioNode): void {
  untap(who);
  try {
    const analyser = node.context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.55;
    analyser.minDecibels = -82;
    analyser.maxDecibels = -22;
    // Silent, but part of the graph: Safari measures nothing on a branch that leads nowhere.
    const sink = node.context.createGain();
    sink.gain.value = 0;
    node.connect(analyser);
    analyser.connect(sink);
    sink.connect(node.context.destination);
    taps.set(who, { node, analyser, sink, bins: new Uint8Array(analyser.frequencyBinCount) });
  } catch (error) {
    // The bars then follow the level alone.
    console.info("The sound of the conversation could not be measured.", error);
  }
}

function untap(who: Speaker): void {
  const tap = taps.get(who);
  if (!tap) return;
  taps.delete(who);
  try {
    tap.node.disconnect(tap.analyser);
  } catch (error) {
    // The call took its own graph down first.
    console.debug("The measured sound was already gone.", error);
  }
  tap.analyser.disconnect();
  tap.sink.disconnect();
}

export function forgetSounds(): void {
  untap("me");
  untap("kael");
}

export function soundLevel(who: Speaker): number {
  return who === "me" ? readVoiceInputLevel() : voiceOutputLevelRef.current ?? 0;
}

const history: Record<Speaker, { at: number; levels: number[] }> = { me: { at: 0, levels: [] }, kael: { at: 0, levels: [] } };

/** The level of the last moments, the newest first. */
function pastLevels(who: Speaker, count: number, level: number): number[] {
  const past = history[who];
  const now = performance.now();
  if (now - past.at >= HISTORY_STEP_MS) {
    past.at = now;
    past.levels = [level, ...past.levels.slice(0, count - 1)];
  }
  return past.levels;
}

/**
 * Fills `out` with 0..1 from the lowest tones of the voice to its highest, all
 * zero in silence. Without the sound itself, the level of the last moments.
 */
export function readBands(who: Speaker, out: Float32Array): void {
  const level = soundLevel(who);
  const past = pastLevels(who, out.length, level);
  const gate = Math.min(1, Math.max(0, (level - QUIET) / (VOICE - QUIET)));
  const tap = taps.get(who);
  let loudest = 0;
  if (tap && gate > 0) {
    tap.analyser.getByteFrequencyData(tap.bins);
    const width = tap.analyser.context.sampleRate / tap.analyser.fftSize;
    const at = (band: number) => LOWEST * (HIGHEST / LOWEST) ** (band / out.length) / width;
    for (let band = 0; band < out.length; band += 1) {
      const from = at(band);
      const to = Math.max(from + 1, at(band + 1));
      let peak = 0;
      for (let bin = Math.floor(from); bin < to && bin < tap.bins.length; bin += 1) peak = Math.max(peak, tap.bins[bin]);
      // High tones carry less: lifted, so that the outer bars live too.
      const share = Math.min(1, (peak / 255) * (1 + 0.7 * (band / out.length)));
      out[band] = share ** 1.4 * gate;
      loudest = Math.max(loudest, share);
    }
  }
  if (loudest > 0) return;
  for (let band = 0; band < out.length; band += 1) {
    out[band] = (past[band] ?? 0) * (1 - 0.6 * (band / out.length));
  }
}
