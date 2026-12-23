import { lazy, Suspense, useEffect } from "react";

import { useAgentChatApi } from "@/components/agentchat/AgentChatStoreContext";
import { closeCards, useCardsStore } from "./cardsStore";

const load = () => import("./CardScreen");
const CardScreen = lazy(load);
/** After the page's own start, which it must not slow down. */
const LOAD_AHEAD_MS = 1_500;

/** Where the voice cards open over the chat stage (hook in components/home/ChatStage.tsx). */
export function CardsSlot() {
  const chat = useAgentChatApi();
  const open = useCardsStore((s) => s.chat === chat);
  // There before the first tap: the screen shows with it, not after a download.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      load().catch((error: unknown) => console.info("The voice screen loads with the tap instead.", error));
    }, LOAD_AHEAD_MS);
    return () => window.clearTimeout(timer);
  }, []);
  // The page is left: no voice and no microphone may outlive the screen.
  useEffect(() => () => { if (useCardsStore.getState().chat === chat) closeCards(); }, [chat]);
  return open ? <Suspense fallback={null}><CardScreen chat={chat} /></Suspense> : null;
}
