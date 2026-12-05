import { useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useAgentChat } from "@/components/agentchat/AgentChatStoreContext";
import { AgentMapButton } from "./AgentMapDialog";
import { KillAllButton } from "./KillAllButton";

/**
 * The agent map's place in the assistant's composer, next to the model picker
 * (hook in components/agentchat/AgentComposer.tsx), with the kill switch
 * that ends every LLM session Dodaios started: reads the open chat
 * itself, so the upstream file only mounts this component. Renders nothing
 * where no query client is mounted (a composer drawn alone, in tests).
 */
export function AgentMapSlot() {
  const client = useContext(QueryClientContext);
  const sessionId = useAgentChat((s) => s.activeSessionId);
  const title = useAgentChat((s) => s.activeSession?.title ?? "");
  if (!client) return null;
  return (
    <>
      <AgentMapButton sessionId={sessionId} chatTitle={title} />
      <KillAllButton />
    </>
  );
}
