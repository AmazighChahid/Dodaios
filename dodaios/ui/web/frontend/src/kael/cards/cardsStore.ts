/**
 * The voice screen: a full-screen way to talk with the assistant through the
 * normal chat. It opens on the conversation, a live call for somebody who
 * drives (`call.ts`, `CallCard.tsx`). Behind it are the cards, where GPT-Live
 * is only the voice that reads a reply and the ear that writes down what the
 * person says. In both, the chat's own engine does the work.
 *
 * Hooks: `useLiveButton` in components/agentchat/AgentComposer.tsx,
 * `usePublishThread` and `<CardsSlot>` in components/home/ChatStage.tsx.
 */
import { useLayoutEffect } from "react";
import { create } from "zustand";

import type { Decide } from "@/components/agentic/threads/ThreadTimeline";
import type { TimelineItem } from "@/components/agentchat/reduce";
import { inCall, restSound, stopReading, unlockSound } from "@/kael/reader/replyReader";
import type { AgentChatStoreHook } from "@/store/agentChat";
import { useCallHost } from "./callHost";
import { closeCall, leaveCall, startCall } from "./call";
import { stopListening } from "./dictation";
import { closeMicrophone, reserveMicrophone } from "./microphone";

/**
 * What the composer's round Live button opens: the voice screen, or with `false`
 * the shipped live call (`useVoiceModeSwitch`, `CallWindow`). This line is the
 * only one to change.
 */
export const LIVE_BUTTON_OPENS_CARDS = true;

/** The conversation as the chat stage draws it. */
export interface Thread {
  items: TimelineItem[];
  /** A message is on its way, or the assistant works. */
  busy: boolean;
  /** The conversation is still being read. */
  opening: boolean;
  onDecide: Decide;
}

/** The conversation, or the cards that read a reply and take a dictation. */
export type Mode = "call" | "cards";

interface CardsState {
  /** The chat the cards are open on; null when they are closed. */
  chat: AgentChatStoreHook | null;
  thread: Thread | null;
  mode: Mode;
  /** When the person last left the screen: what ended since is news to them. */
  seenMs: number;
}

export const useCardsStore = create<CardsState>(() => ({ chat: null, thread: null, mode: "call", seenMs: 0 }));

const SEEN_KEY = "kael.cards.seen.v1";

function lastSeen(): number {
  try {
    return Number(window.localStorage.getItem(SEEN_KEY)) || Date.now();
  } catch {
    return Date.now(); // storage blocked: only what ends from now on is news
  }
}

function markSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch {
    /* storage blocked: the next opening starts from its own time */
  }
}

/** Opens the screen and starts the conversation, in the tap that allows the microphone and the sound. */
export function openCards(chat: AgentChatStoreHook): void {
  useCardsStore.setState({ chat, thread: null, mode: "call", seenMs: lastSeen() });
  void startCall(chat);
}

/** From the conversation to the cards; this tap allows the microphone and every later reading. */
export function showCards(): void {
  leaveCall();
  if (!inCall()) reserveMicrophone();
  unlockSound();
  useCardsStore.setState({ mode: "cards" });
}

/** From the cards to the conversation, which starts at once. */
export function showCall(chat: AgentChatStoreHook): void {
  useCardsStore.setState({ mode: "call" });
  void startCall(chat);
}

/** Voice, conversation and microphone stop; the chat goes on as it was. A message not sent is still there next time. */
export function closeCards(): void {
  closeCall();
  stopReading();
  stopListening();
  closeMicrophone();
  restSound();
  markSeen();
  useCardsStore.setState({ chat: null, thread: null });
}

/** The composer's Live button: the shipped switch, whose tap opens the voice screen. */
export function useLiveButton<T extends { enter: () => void; busy: boolean }>(shipped: T, chat: AgentChatStoreHook): T {
  useCallHost();
  if (!LIVE_BUTTON_OPENS_CARDS) return shipped;
  return { ...shipped, busy: false, enter: () => openCards(chat) };
}

/** Hands the drawn conversation to the cards while they are open on this chat. */
export function usePublishThread(chat: AgentChatStoreHook, items: TimelineItem[], busy: boolean, opening: boolean, onDecide: Decide): void {
  const open = useCardsStore((s) => s.chat === chat);
  useLayoutEffect(() => {
    if (open) useCardsStore.setState({ thread: { items, busy, opening, onDecide } });
  }, [open, items, busy, opening, onDecide]);
}
