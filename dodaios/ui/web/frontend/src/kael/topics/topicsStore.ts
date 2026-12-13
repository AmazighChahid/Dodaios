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
  /**
   * When the person last cleared the conversation (server clock, ms; 0 or
   * absent: never). The thread shows nothing from before it, and no topic
   * opened before it.
   */
  cleared_ms?: number;
}

const EMPTY: TopicsOverview = { session_id: "", topics: [], messages: {}, placements: [], cleared_ms: 0 };

/**
 * The open topics a message can go to besides `topicId`: every topic not
 * archived, most recently active first. The question card ("topic X or a new
 * subject?") and the move menu of a routed message offer the same list.
 */
export function openTopicsExcept(overview: TopicsOverview, topicId: string): TopicCard[] {
  return overview.topics.filter((card) => card.topic_id !== topicId && !card.archived);
}

/** The topics the thread still shows: the ones opened after the last clear. */
export function topicsSinceClear(overview: TopicsOverview): TopicCard[] {
  const cleared = overview.cleared_ms ?? 0;
  return cleared ? overview.topics.filter((topic) => topic.created_ms > cleared) : overview.topics;
}

/** What `POST .../kael/topics/clear` answers. */
export interface ClearResult {
  cleared_ms: number;
  archived: number;
  /** Titles of the topics still working: their work goes on. */
  running: string[];
  /** Messages that waited on a topic question, dropped unsent. */
  dropped: number;
}

/**
 * Clear the whole main conversation on the server: the model starts fresh,
 * every topic is archived, a message waiting on a question is dropped.
 * Nothing is deleted or stopped. `null` when the backend has no such route
 * (Kael's patches off): the caller falls back to the shipped fresh start.
 */
export async function clearConversation(): Promise<ClearResult | null> {
  const res = await fetch("/api/agent-chat/kael/topics/clear", { method: "POST" });
  if (res.status === 404 || res.status === 405) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchTopics(): Promise<TopicsOverview> {
  const res = await fetch("/api/agent-chat/kael/topics");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** A failed topic request, with its status (409: the message is still being answered). */
export class TopicRequestError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/**
 * Move a message to `topicId`, or to a new branch named `title` when `topicId`
 * is "": a routed message's id, or the id `fetchExchanges` gives a message
 * written straight into a chat. An answered message is placed without
 * running again; a waiting or running routed one runs again there.
 */
export async function moveTopicMessage(messageId: string, topicId: string, title = ""): Promise<{ topic_id: string; title: string }> {
  const res = await fetch(`/api/agent-chat/kael/topics/messages/${encodeURIComponent(messageId)}/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(topicId ? { topic_id: topicId } : { title }),
  });
  if (!res.ok) throw new TopicRequestError(res.status);
  return res.json();
}

/** One message the person wrote in the main conversation or a branch (`list_exchanges`). */
export interface Exchange {
  /** What a move takes. */
  message_id: string;
  /** The chat session it was written in, and the `seq` of its event there. */
  session_id: string;
  seq: number;
  topic_id: string;
  state: "done" | "running" | "waiting";
}

export async function fetchExchanges(): Promise<Exchange[]> {
  const res = await fetch("/api/agent-chat/kael/topics/exchanges");
  if (!res.ok) throw new TopicRequestError(res.status);
  const body = (await res.json()) as { exchanges?: Exchange[] };
  return body.exchanges ?? [];
}

/**
 * Move the person's message written as event `seq` of chat `sessionId` (the
 * main conversation or a branch): found among the exchanges, then moved as
 * any other. A message with no exchange yet (never answered, steered into a
 * running turn) throws a 409, as one still being answered does.
 */
export async function moveWrittenMessage(sessionId: string, seq: number, topicId: string, title = ""): Promise<void> {
  const found = (await fetchExchanges()).find((entry) => entry.session_id === sessionId && entry.seq === seq);
  if (!found) throw new TopicRequestError(409);
  await moveTopicMessage(found.message_id, topicId, title);
}

/** Archive a topic on the server (every device stops showing its chip). */
export async function archiveTopic(topicId: string): Promise<void> {
  const res = await fetch(`/api/agent-chat/kael/topics/${encodeURIComponent(topicId)}/archive`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/**
 * The person's answer to a topic question: the topic it named, another open
 * topic (`topicId`), or a new one. A 409 (already answered or sent by
 * default) is no failure.
 */
export async function answerTopicQuestion(questionId: string, choice: "topic" | "new", topicId = ""): Promise<void> {
  const res = await fetch(`/api/agent-chat/kael/topics/questions/${encodeURIComponent(questionId)}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(choice === "topic" && topicId ? { choice, topic_id: topicId } : { choice }),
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

/**
 * The main conversation and its last clear, kept on this device: a page that
 * opens hides what came before the clear at once, not after the first read.
 */
const CLEARED_KEY = "kael.topics.cleared.v1";

function rememberedClear(): TopicsOverview {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(CLEARED_KEY) ?? "null");
    if (raw && typeof raw === "object" && "session_id" in raw && "cleared_ms" in raw) {
      const { session_id: sessionId, cleared_ms: clearedMs } = raw as { session_id: unknown; cleared_ms: unknown };
      if (typeof sessionId === "string" && typeof clearedMs === "number" && clearedMs > 0) {
        return { ...EMPTY, session_id: sessionId, cleared_ms: clearedMs };
      }
    }
  } catch (err) {
    // A corrupt or unavailable preference: the first read brings the clear.
    console.info("The last clear could not be read on this device.", err);
  }
  return EMPTY;
}

function rememberClear(overview: TopicsOverview): void {
  try {
    if (overview.cleared_ms) localStorage.setItem(CLEARED_KEY, JSON.stringify({ session_id: overview.session_id, cleared_ms: overview.cleared_ms }));
    else localStorage.removeItem(CLEARED_KEY);
  } catch (err) {
    // The server keeps the clear; this device only hides it a moment later.
    console.info("The last clear could not be kept on this device.", err);
  }
}

/** Archived here, not yet confirmed by a read: a poll that was already on its way keeps them hidden. */
const archiving = new Set<string>();

function withArchived(overview: TopicsOverview): TopicsOverview {
  if (!archiving.size) return overview;
  return { ...overview, topics: overview.topics.map((topic) => (archiving.has(topic.topic_id) && !topic.archived ? { ...topic, archived: true } : topic)) };
}

export const useTopicsStore = create<TopicsStore>((set, get) => ({
  overview: rememberedClear(),
  loading: false,
  refresh: () => {
    // One read at a time; a second caller shares it.
    inflight ??= (async () => {
      set({ loading: true });
      try {
        const overview = withArchived(await fetchTopics());
        rememberClear(overview);
        set({ overview });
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
