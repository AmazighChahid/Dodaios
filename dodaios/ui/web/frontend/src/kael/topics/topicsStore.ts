/**
 * Topic branches of the assistant's main conversation: what the Kael routes
 * return (`kael/src/dodaios_kael/topics`), kept in one store that the topic
 * chips, the merged thread (`topicThread.ts`), the branch header and the
 * labels of routed messages all read.
 */
import { create } from "zustand";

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
}

/** Where one routed message went. */
export interface RoutedMessage {
  topic_id: string;
  title: string;
  moved: boolean;
}

export interface TopicsOverview {
  /** The main conversation the branches belong to. */
  session_id: string;
  topics: TopicCard[];
  messages: Record<string, RoutedMessage>;
}

const EMPTY: TopicsOverview = { session_id: "", topics: [], messages: {} };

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
}

let inflight: Promise<void> | null = null;

export const useTopicsStore = create<TopicsStore>((set) => ({
  overview: EMPTY,
  loading: false,
  refresh: () => {
    // One read at a time; a second caller shares it.
    inflight ??= (async () => {
      set({ loading: true });
      try {
        set({ overview: await fetchTopics() });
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
}));

/** The card of the branch carried by `sessionId`, if it is one. */
export function branchOf(overview: TopicsOverview, sessionId: string | null): TopicCard | null {
  if (!sessionId) return null;
  return overview.topics.find((topic) => topic.session_id === sessionId) ?? null;
}
