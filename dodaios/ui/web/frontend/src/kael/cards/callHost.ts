/**
 * What a conversation has to know before it can start: whether this browser
 * holds the call or the app does, and how the voice service wants it opened.
 * Read when the Live button is there, so that the tap waits for neither.
 */
import { useContext, useEffect } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";

import { fetchVoiceRuntimeState } from "@/lib/voiceApi";

const HOST_KEY = "kael.cards.browserCall.v1";
/** The query of `useVoiceMode`, which the call's own control reads (`BrowserRealtimeControl`). */
const VOICE_MODE = ["voice-mode"];
const VOICE_MODE_MS = 10_000;

let client: QueryClient | null = null;
let known: boolean | null = null;
let reading: Promise<boolean | null> | null = null;

function remembered(): boolean | null {
  try {
    const value = window.localStorage.getItem(HOST_KEY);
    return value === null ? null : value === "1";
  } catch {
    return null; // storage blocked: asked once per page
  }
}

function read(): Promise<boolean | null> {
  reading ??= fetchVoiceRuntimeState().then((state) => {
    if (!state) return null;
    known = state.browserCall;
    try {
      window.localStorage.setItem(HOST_KEY, known ? "1" : "0");
    } catch {
      /* storage blocked: known for this page only */
    }
    return known;
  }).finally(() => { reading = null; });
  return reading;
}

/** Whether this browser holds the call, as far as it is known without asking; null when it is not. */
export function knownHost(): boolean | null {
  return known ?? remembered();
}

/** An opening failed: nothing remembered counts for the next one. */
export function forgetHost(): void {
  known = null;
  try {
    window.localStorage.removeItem(HOST_KEY);
  } catch {
    /* storage blocked: nothing was kept */
  }
}

/** Whether the call's control knows how to open it; without a client to ask, it is taken to. */
export function voiceModeKnown(): boolean {
  return !client || client.getQueryData(VOICE_MODE) !== undefined;
}

function voiceModeRead(): Promise<void> {
  const from = client;
  if (!from || voiceModeKnown()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      stop();
      window.clearTimeout(timer);
      // The control takes the answer over with its next render.
      window.setTimeout(resolve, 50);
    };
    const timer = window.setTimeout(done, VOICE_MODE_MS);
    const stop = from.getQueryCache().subscribe(() => { if (voiceModeKnown()) done(); });
  });
}

/** Asks what is not known yet; fails like a `fetch` without a connection when the app does not answer. */
export async function browserHoldsCall(): Promise<boolean> {
  const [host] = await Promise.all([known ?? read(), voiceModeRead()]);
  if (host === null) throw new TypeError("The app did not say who holds the call.");
  return host;
}

/** Reads it ahead of the tap (the composer's Live button). */
export function useCallHost(): void {
  const queries = useContext(QueryClientContext);
  useEffect(() => {
    if (queries) client = queries;
    // It answers null by itself without a connection: the tap asks again.
    if (known === null) void read();
  }, [queries]);
}
