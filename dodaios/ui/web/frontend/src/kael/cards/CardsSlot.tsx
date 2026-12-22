import { lazy, Suspense, useEffect } from "react";

import { useAgentChatApi } from "@/components/agentchat/AgentChatStoreContext";
import { closeCards, useCardsStore } from "./cardsStore";

const CardScreen = lazy(() => import("./CardScreen"));

/** Where the voice cards open over the chat stage (hook in components/home/ChatStage.tsx). */
export function CardsSlot() {
  const chat = useAgentChatApi();
  const open = useCardsStore((s) => s.chat === chat);
  // The page is left: no voice and no microphone may outlive the screen.
  useEffect(() => () => { if (useCardsStore.getState().chat === chat) closeCards(); }, [chat]);
  return open ? <Suspense fallback={null}><CardScreen chat={chat} /></Suspense> : null;
}
