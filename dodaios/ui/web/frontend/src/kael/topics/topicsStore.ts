/**
 * Topic branches of the assistant's main conversation: what the Kael routes
 * return (`kael/src/dodaios_kael/topics`), kept in one store that the topic
 * chips, the merged thread (`topicThread.ts`), the branch header and the
 * labels of routed messages all read.
 */
import { create } from "zustand";

import type { ChatAttachment } from "@/lib/agentChatApi";

/** Notice kinds; the same names as `MESSAGE_NOTICE`... in `dodaios_kael/topics/service.py`. */
export const TOPIC_MESSAGE_NOTICE = "kael_topic_message";
export const TOPIC_MOVED_NOTICE = "kael_topic_moved";
export const TOPIC_MOVED_OUT_NOTICE = "kael_topic_moved_out";
/** The router asks: does this message continue topic X, or start a new subject? */
export const TOPIC_QUESTION_NOTICE = "kael_topic_question";

export type TopicState = "running" | "waiting" | "blocked" | "done";

/** One branch as a card. */
export interface TopicCard {
  topic_id: string;
  /** The chat session that carries the branch. */
  session_id: string;
  title: string;
  state: TopicState;
  /** The last line of the newest answer that says something; "" before any. */
  last_line: string;
  last_from: "assistant" | "person" | "";
  updated_ms: number;
  created_ms: number;
  /**
   * The person archived it: no chip, the router sends it nothing new. Its
   * messages stay in the merged thread and its work goes on.
   */
  archived?: boolean;
}

/** Where one routed message went. */
export interface RoutedMessage {
  topic_id: string;
  title: string;
  moved: boolean;
}

/**
 * A message put under another topic without running again: its exchange (the
 * message and the turns that answered it) stays in the chat session where it
 * ran, events `from_seq` to `to_seq` (excluded; 0 = still open), and is drawn
 * under `topic_id`.
 */
export interface Placement {
  message_id: string;
  session_id: string;
  from_seq: number;
  to_seq: number;
  /** What the person wrote: a result that comes back later follows it. */
  text: string;
  topic_id: string;
}

export interface TopicsOverview {
  /** The main conversation the branches belong to. */
  session_id: string;
  topics: TopicCard[];
  messages: Record<string, RoutedMessage>;
  /** Absent from a backend older than reclassifying. */
  placements?: Placement[];
}

const EMPTY: TopicsOverview = { session_id: "", topics: [], messages: {}, placements: [] };

export async function fetchTopics(): Promise<TopicsOverview> {
  const res = await fetch("/api/agent-chat/kael/topics");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Move a routed message to `topicId`, or to a new branch named `title` when `topicId` is "". */
export async function moveTopicMessage(messageId: string, topicId: string, title = ""): Promise<{ topic_id: string; title: string }> {
  const res = await fetch(`/api/agent-chat/kael/topics/messages/${encodeURIComponent(messageId)}/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(topicId ? { topic_id: topicId } : { title }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** The backend has no route to open a topic yet: it was not restarted since the route came. */
export class TopicRouteMissing extends Error {}

/** Open a new topic with a message (the composer's tag on "new topic"); the router is not asked. */
export async function startTopic(text: string, attachments: ChatAttachment[], toolChoices: string[]): Promise<{ topic_id: string; title: string; message_id: string }> {
  const res = await fetch("/api/agent-chat/kael/topics/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      attachments,
      ...(toolChoices.length ? { tool_choices: toolChoices } : {}),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  });
  if (res.status === 404 || res.status === 405) throw new TopicRouteMissing(`HTTP ${res.status}`);
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { detail?: unknown } | null;
    throw new Error(typeof body?.detail === "string" ? body.detail : `HTTP ${res.status}`);
  }
  return res.json();
}

/** Archive a topic on the server (every device stops showing its chip). */
export async function archiveTopic(topicId: string): Promise<void> {
  const res = await fetch(`/api/agent-chat/kael/topics/${encodeURIComponent(topicId)}/archive`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** The person's answer to a topic question; a 409 (already answered or sent by default) is no failure. */
export async function answerTopicQuestion(questionId: string, choice: "topic" | "new"): Promise<void> {
  const res = await fetch(`/api/agent-chat/kael/topics/questions/${encodeURIComponent(questionId)}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ choice }),
  });
  if (!res.ok && res.status !== 409) throw new Error(`HTTP ${res.status}`);
}

interface TopicsStore {
  overview: TopicsOverview;
  /** A read is on its way. */
  loading: boolean;
  refresh: () => Promise<void>;
  /** Hide a topic's chip at once, then archive it on the server; a failure shows it again. */
  archive: (topicId: string) => Promise<void>;
}

let inflight: Promise<void> | null = null;

/** Archived here, not yet confirmed by a read: a poll that was already on its way keeps them hidden. */
const archiving = new Set<string>();

function withArchived(overview: TopicsOverview): TopicsOverview {
  if (!archiving.size) return overview;
  return { ...overview, topics: overview.topics.map((topic) => (archiving.has(topic.topic_id) && !topic.archived ? { ...topic, archived: true } : topic)) };
}

export const useTopicsStore = create<TopicsStore>((set, get) => ({
  overview: EMPTY,
  loading: false,
  refresh: () => {
    // One read at a time; a second caller shares it.
    inflight ??= (async () => {
      set({ loading: true });
      try {
        set({ overview: withArchived(await fetchTopics()) });
      } catch (err) {
        // The cards keep what they showed; the next poll tries again.
        console.info("Topic branches could not be read.", err);
      } finally {
        set({ loading: false });
        inflight = null;
      }
    })();
    return inflight;
  },
  archive: async (topicId) => {
    archiving.add(topicId);
    set({ overview: withArchived(get().overview) });
    try {
      await archiveTopic(topicId);
    } catch (err) {
      console.info("The topic could not be archived.", err);
      archiving.delete(topicId);
      const { overview } = get();
      set({ overview: { ...overview, topics: overview.topics.map((topic) => (topic.topic_id === topicId ? { ...topic, archived: false } : topic)) } });
      await get().refresh();
      return;
    }
    // Every read from now on carries `archived` from the server.
    await get().refresh();
    archiving.delete(topicId);
  },
}));

/** The card of the branch carried by `sessionId`, if it is one. */
export function branchOf(overview: TopicsOverview, sessionId: string | null): TopicCard | null {
  if (!sessionId) return null;
  return overview.topics.find((topic) => topic.session_id === sessionId) ?? null;
}
