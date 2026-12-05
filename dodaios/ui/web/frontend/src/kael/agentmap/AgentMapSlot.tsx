import { useAgentChat } from "@/components/agentchat/AgentChatStoreContext";
import { AgentMapButton } from "./AgentMapDialog";

/**
 * The agent map's place in the chat dock (hook in components/home/ChatStage.tsx):
 * reads the open chat itself, so the upstream file only mounts this component.
 */
export function AgentMapSlot() {
  const sessionId = useAgentChat((s) => s.activeSessionId);
  const title = useAgentChat((s) => s.activeSession?.title ?? "");
  return <AgentMapButton sessionId={sessionId} chatTitle={title} className="absolute -top-3 right-6 z-10" />;
}
