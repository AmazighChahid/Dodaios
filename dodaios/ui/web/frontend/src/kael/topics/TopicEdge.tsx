import type { ReactNode } from "react";

import { AgentChatStoreProvider } from "@/components/agentchat/AgentChatStoreContext";
import type { AgentChatStoreHook } from "@/store/agentChat";
import { markOf, useTopicColours } from "./topicThread";

/** A row as the timeline draws it (`DrawnRow` in components/agentchat/AgentTimeline.tsx). */
interface DrawnLike {
  id: string;
  item?: unknown;
  row?: unknown;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** The timeline item a drawn row stands for: a group's first item, a turn part's turn. */
function itemOf(drawn: DrawnLike): object | undefined {
  const item = record(drawn.item);
  if (item) {
    if ((item.type === "internal_run" || item.type === "background_run") && Array.isArray(item.items)) {
      return record(item.items[0]) ?? undefined;
    }
    return item;
  }
  const row = record(drawn.row);
  if (!row) return undefined;
  if (row.kind === "turn_part") return record(record(row.part)?.turn) ?? undefined;
  return record(row.item) ?? undefined;
}

/**
 * Mark one row of the merged thread with its topic's colour (hook in
 * components/agentchat/AgentTimeline.tsx). A topic's row also answers to its
 * own session: its approval, question and credential cards act there. Rows
 * of any other timeline (an agent's chat, a side thread's answer) are drawn
 * as they are.
 */
export function topicEdge(drawn: DrawnLike, node: ReactNode): ReactNode {
  const mark = markOf(itemOf(drawn));
  if (!mark) return node;
  return <TopicRow key={drawn.id} topic={mark.topic} store={mark.store}>{node}</TopicRow>;
}

function TopicRow({ topic, store, children }: { topic: string; store?: AgentChatStoreHook; children: ReactNode }) {
  const colours = useTopicColours();
  const colour = topic ? colours.get(topic) : undefined;
  const row = (
    <div
      data-testid="kael-topic-row"
      data-topic={topic || "main"}
      className="relative min-w-0 border-l-[3px] pl-3"
      // The main conversation's own messages stay neutral: the edge is there, unpainted, so nothing shifts.
      style={{ borderLeftColor: colour ?? "transparent" }}
    >
      {children}
    </div>
  );
  return store ? <AgentChatStoreProvider store={store}>{row}</AgentChatStoreProvider> : row;
}
