import {
  sideThreadOf, waitsOnCard, type NoticeItem, type TimelineItem, type ToolBlock, type TurnItem,
} from "@/components/agentchat/reduce";
import { sideThreadMessages } from "@/components/agentchat/SideThread";
import type { Translate } from "@/components/agentchat/traceEntries";
import { finalReply } from "@/kael/reader/replyText";
import { markOf } from "@/kael/topics/topicThread";
import { TOPIC_MESSAGE_NOTICE, TOPIC_QUESTION_NOTICE, type TopicsOverview } from "@/kael/topics/topicsStore";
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

/**
 * A request the assistant works on, in the person's words ("" when nobody wrote it).
 * `asked`: no turn has taken it up yet. `agents`: its turn is over, the agents it sent out still work.
 */
export interface Work { id: string; text: string; sinceMs: number; state: "asked" | "running" | "agents" }

/** Agents that never reported within this are gone, not at work. */
const AGENTS_MS = 12 * 3_600_000;

/**
 * Everything under way: the turns and side threads that run, the requests whose
 * agents still work after the turn closed and, among what was asked after
 * `afterMs`, the messages no turn has taken up yet.
 */
export function openWork(items: readonly TimelineItem[], afterMs: number): Work[] {
  const running: Work[] = [];
  const asked = new Map<string, Work[]>();
  const words = new Map<string, string>();
  const later = new Map<string, Work>();
  for (const item of items) {
    const topic = markOf(item)?.topic ?? "";
    if (item.type === "turn") {
      asked.delete(topic);
      const work = { id: item.id, text: words.get(topic) ?? "", sinceMs: item.startedMs };
      if (item.status === "running" && !item.provisional) running.push({ ...work, state: "running" });
      else if (item.background?.length) later.set(work.text, { ...work, state: "agents" });
      continue;
    }
    const side = sideThreadOf(item);
    if (side?.running) running.push({ id: item.id, text: side.item.text, sinceMs: item.tsMs, state: "running" });
    const message = (item.type === "user" && item.origin !== "control") || (item.type === "notice" && item.kind === TOPIC_MESSAGE_NOTICE);
    if (!message) continue;
    const text = item.text.trim();
    words.set(topic, text);
    // The result of an earlier request comes back in a turn of its own.
    if (item.type === "user" && item.origin === "background") later.delete(text);
    else asked.set(topic, [...asked.get(topic) ?? [], { id: item.id, text, sinceMs: item.tsMs, state: "asked" }]);
  }
  const waiting = [...asked.values()].flat().filter((work) => work.sinceMs > afterMs);
  const agents = [...later.values()].filter((work) => work.sinceMs > Date.now() - AGENTS_MS);
  return [...running, ...agents, ...waiting].sort((a, b) => a.sinceMs - b.sinceMs);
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
