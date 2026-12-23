/**
 * The voice cards: a full-screen way to talk with the assistant through the
 * normal chat. GPT-Live is only the voice that reads a reply and the ear that
 * writes down what the person says; the chat's own engine answers.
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
import { closeCall } from "./call";
import { stopListening } from "./dictation";
import { closeMicrophone, reserveMicrophone } from "./microphone";

/**
 * What the composer's round Live button opens. The cards have the live call too
 * (their "Conversation" button, `call.ts`); `false` opens the shipped one straight
 * away (`useVoiceModeSwitch`, `CallWindow`): this line is the only one to change.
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

interface CardsState {
  /** The chat the cards are open on; null when they are closed. */
  chat: AgentChatStoreHook | null;
  thread: Thread | null;
}

export const useCardsStore = create<CardsState>(() => ({ chat: null, thread: null }));

/** Opens the cards, from the tap that also allows the microphone and the sound of every later reading. */
export function openCards(chat: AgentChatStoreHook): void {
  if (!inCall()) reserveMicrophone();
  unlockSound();
  useCardsStore.setState({ chat, thread: null });
}

/** Voice, conversation and microphone stop; the chat goes on as it was. A message not sent is still there next time. */
export function closeCards(): void {
  closeCall();
  stopReading();
  stopListening();
  closeMicrophone();
  restSound();
  useCardsStore.setState({ chat: null, thread: null });
}

/** The composer's Live button: the shipped switch, whose tap opens the cards. */
export function useLiveButton<T extends { enter: () => void; busy: boolean }>(shipped: T, chat: AgentChatStoreHook): T {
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
