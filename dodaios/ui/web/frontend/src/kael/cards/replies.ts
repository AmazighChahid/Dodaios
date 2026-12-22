import {
  sideThreadOf, waitsOnCard, type NoticeItem, type TimelineItem, type ToolBlock, type TurnItem,
} from "@/components/agentchat/reduce";
import { sideThreadMessages } from "@/components/agentchat/SideThread";
import type { Translate } from "@/components/agentchat/traceEntries";
import { finalReply } from "@/kael/reader/replyText";
import { markOf } from "@/kael/topics/topicThread";
import { TOPIC_QUESTION_NOTICE, type TopicsOverview } from "@/kael/topics/topicsStore";
import type { AgentChatStoreHook } from "@/store/agentChat";

/** A finished answer of the assistant: a turn, or a side thread's (a message sent while a turn ran). */
export interface Reply {
  id: string;
  item: TurnItem | NoticeItem;
  failed: boolean;
  /** When it ended, on the app's clock; null when the event does not say. */
  endedMs: number | null;
}

/** What the thread holds for the cards: the answers that are over, in order, and the work under way. */
export function readThread(items: readonly TimelineItem[]): { replies: Reply[]; running: string[] } {
  const replies: Reply[] = [];
  const running: string[] = [];
  for (const item of items) {
    if (item.type === "turn") {
      // Stopped on screen, not confirmed yet: it can still end otherwise.
      if (item.status === "running" || item.provisional) { running.push(item.id); continue; }
      replies.push({
        id: item.id, item, failed: item.status === "error",
        endedMs: item.durationMs === null ? null : item.startedMs + item.durationMs,
      });
      continue;
    }
    const side = sideThreadOf(item);
    if (!side) continue;
    if (side.running) { running.push(item.id); continue; }
    const ended = side.item.data.finished_ms;
    replies.push({
      id: item.id, item: side.item, failed: side.item.resolved !== "done",
      endedMs: typeof ended === "number" ? ended : null,
    });
  }
  return { replies, running };
}

const texts = new WeakMap<object, string>();

/** The words of the reply, as the thread shows them once its work is folded. */
export function replyWords(reply: Reply, t: Translate, lang: string): string {
  const known = texts.get(reply.item);
  if (known !== undefined) return known;
  const words = reply.item.type === "turn"
    ? finalReply(reply.item, t, lang)
    : sideThreadMessages(reply.item.data).join("\n\n");
  texts.set(reply.item, words);
  return words;
}

/** A call that waits for the person, with the branch session its answer goes to. */
export interface Request {
  block: ToolBlock;
  store?: AgentChatStoreHook;
}

export function openRequests(items: readonly TimelineItem[]): Request[] {
  return items.flatMap((item) => {
    if (item.type !== "turn") return [];
    const waiting = item.blocks.filter((block): block is ToolBlock => block.kind === "tool" && (waitsOnCard(block)
      || Boolean(block.approval && block.approval.decision === null && !block.approval.answering && !block.approval.deferred)));
    return waiting.map((block) => ({ block, store: markOf(item)?.store }));
  });
}

/** The messages that wait for "topic X or a new subject?". */
export function openTopicQuestions(items: readonly TimelineItem[], overview: TopicsOverview): NoticeItem[] {
  return items.filter((item): item is NoticeItem => item.type === "notice" && item.kind === TOPIC_QUESTION_NOTICE
    && !overview.messages[String(item.data.question_id ?? "")] && !overview.messages[String(item.data.message_id ?? "")]);
}
