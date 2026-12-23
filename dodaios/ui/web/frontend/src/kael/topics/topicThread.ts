/**
 * Topic branches drawn as ONE conversation.
 *
 * Each topic keeps its own chat session on the backend (that keeps every
 * assistant turn on one subject); only the display merges. On the assistant's
 * main conversation, every message of every branch stands in the one thread,
 * in time order, each marked with its topic's colour (`TopicEdge`). A row of
 * chips above the thread (`TopicsBar`) filters it to one topic; with a chip
 * selected, what the composer sends goes straight into that topic's session.
 * A message the person put under another topic without running it again
 * (`placements`) is drawn there, with the turns that answered it, though they
 * stay in the session where they ran (`placeItems`). Once the person cleared
 * the conversation (`cleared_ms`), nothing from before stands in it: neither
 * the main conversation's items nor any topic opened before the clear.
 *
 * Hooks: `useTopicThread` and `useTopicDecide` in components/home/ChatStage.tsx,
 * `topicEdge` in components/agentchat/AgentTimeline.tsx (kael/HOOKS.md).
 */
import { useCallback, useEffect, useMemo, useReducer } from "react";
import { create } from "zustand";

import { createAgentChatStore, useAgentChatStore, type AgentChatStore, type AgentChatStoreHook } from "@/store/agentChat";
import { withOutbox } from "@/components/agentchat/outbox";
import { withoutAnsweredResults } from "@/components/agentchat/agentResults";
import { withoutBackgroundNotices } from "@/components/agentchat/backgroundNotices";
import type { NoticeItem, TimelineItem } from "@/components/agentchat/reduce";
import { TOPIC_MESSAGE_NOTICE, TOPIC_MOVED_NOTICE, TOPIC_QUESTION_NOTICE, topicsSinceClear, useTopicsStore, type Placement, type TopicCard, type TopicsOverview } from "./topicsStore";

// ------------------------------------------------------------------ colours

/**
 * One colour per topic, in the order the topics were opened, so a topic keeps
 * its colour for good. Ten hues that stay apart on light and dark grounds;
 * past ten they repeat, and the chips tell those topics apart.
 */
const PALETTE = [
  "#3b82f6", // blue
  "#f59e0b", // amber
  "#10b981", // emerald
  "#ec4899", // pink
  "#8b5cf6", // violet
  "#06b6d4", // cyan
  "#ef4444", // red
  "#84cc16", // lime
  "#f97316", // orange
  "#14b8a6", // teal
];

/** Topic id -> its colour. */
export function topicColours(topics: readonly TopicCard[]): Map<string, string> {
  const byAge = [...topics].sort((a, b) => a.created_ms - b.created_ms || a.topic_id.localeCompare(b.topic_id));
  return new Map(byAge.map((topic, index) => [topic.topic_id, PALETTE[index % PALETTE.length]]));
}

export function useTopicColours(): Map<string, string> {
  const topics = useTopicsStore((s) => s.overview.topics);
  return useMemo(() => topicColours(topics), [topics]);
}

// ------------------------------------------------------------ filter, dots

interface ThreadState {
  /** The topic the thread is filtered to; `null` shows every message. */
  filter: string | null;
  /** Topics with a reply the person has not seen (not shown when it landed). */
  unread: Record<string, true>;
  setFilter: (topicId: string | null) => void;
}

export const useTopicThreadStore = create<ThreadState>((set) => ({
  filter: null,
  unread: {},
  setFilter: (topicId) => set({ filter: topicId }),
}));

/** Select a topic's chip, or every message again when it is the one selected. */
export function toggleTopicFilter(topicId: string): void {
  const { filter, setFilter } = useTopicThreadStore.getState();
  setFilter(filter === topicId ? null : topicId);
}

// ------------------------------------------------------- branch sessions

interface Branch {
  store: AgentChatStoreHook;
  connected: boolean;
}

/** One read-only view per branch session, kept for the life of the page. */
const branches = new Map<string, Branch>();
/** Branches whose socket stays open (running, waiting, active lately). */
const live = new Set<string>();
/** A branch quiet for longer than this is read once, then its socket closes. */
const LIVE_MS = 30 * 60_000;

function branch(sessionId: string): Branch {
  let entry = branches.get(sessionId);
  if (!entry) {
    // Never the chat on stage: a voice call must not continue in a branch.
    entry = { store: createAgentChatStore("jarvis", `topic:${sessionId}`, { voice: false }), connected: false };
    branches.set(sessionId, entry);
  }
  return entry;
}

function connect(sessionId: string): Branch {
  const entry = branch(sessionId);
  if (!entry.connected) {
    entry.connected = true;
    entry.store.getState().openSession(sessionId);
  }
  return entry;
}

/** A conversation is on: its line is not shared with the transcripts of quiet topics (`cards/call.ts`). */
let quietHeld = false;
/** Quiet branches not read because of it. */
const postponed = new Set<string>();

/**
 * Keeps the quiet topics unread while a call opens and runs. On a phone their
 * transcripts, tens of megabytes read again with every page, would take the
 * line from the call. A topic that works or was active lately stays connected.
 */
export function holdQuietTopics(on: boolean): void {
  if (quietHeld === on) return;
  quietHeld = on;
  if (on) {
    for (const [sessionId, entry] of branches) {
      if (!entry.connected || live.has(sessionId) || !entry.store.getState().opening) continue;
      disconnect(sessionId);
      postponed.add(sessionId);
    }
    return;
  }
  const waiting = [...postponed];
  postponed.clear();
  waiting.forEach(connect);
}

function disconnect(sessionId: string): void {
  const entry = branches.get(sessionId);
  if (!entry?.connected) return;
  entry.connected = false;
  entry.store.getState().disconnect();
}

function isLive(topic: TopicCard, now: number): boolean {
  return topic.state === "running" || topic.state === "waiting" || now - topic.updated_ms < LIVE_MS;
}

/** The store of a topic's branch, when the topic is one of the main conversation's. */
function topicStore(topicId: string): AgentChatStoreHook | null {
  const topic = useTopicsStore.getState().overview.topics.find((card) => card.topic_id === topicId);
  return topic ? connect(topic.session_id).store : null;
}

// --------------------------------------------- composer: straight to a topic

/**
 * With a chip selected on the main conversation, a message from the composer
 * goes straight into that topic's session; with none, the main conversation
 * routes it as before. Installed once, on the front page's store: the
 * composer calls `send` on whichever store it stands on.
 */
function installSend(): void {
  const shipped = useAgentChatStore.getState().send;
  const send: AgentChatStore["send"] = (text, attachments, toolChoices, onSessionCreated, delivery) => {
    const { filter } = useTopicThreadStore.getState();
    const main = useTopicsStore.getState().overview.session_id;
    const store = filter && main && useAgentChatStore.getState().activeSessionId === main ? topicStore(filter) : null;
    // The topic's own turn: "after" / "now" are about the main conversation's turn.
    if (store) return store.getState().send(text, attachments, toolChoices);
    return shipped(text, attachments, toolChoices, onSessionCreated, delivery);
  };
  useAgentChatStore.setState({ send });
}

installSend();

// ------------------------------------------------------------- approvals

type DecideFn = AgentChatStore["decide"];

function ownsApproval(store: AgentChatStoreHook, approvalId: string): boolean {
  const { timeline } = store.getState();
  if (timeline.pendingApprovals.some((approval) => approval.approvalId === approvalId)) return true;
  return timeline.items.some((item) => item.type === "turn" && item.blocks.some((block) => block.kind === "tool" && block.approval?.approvalId === approvalId));
}

/** An approval card of a branch's turn is answered in that branch's session. */
export function useTopicDecide(decide: DecideFn): DecideFn {
  return useCallback<DecideFn>((approvalId, ...rest) => {
    for (const entry of branches.values()) {
      if (ownsApproval(entry.store, approvalId)) return entry.store.getState().decide(approvalId, ...rest);
    }
    return decide(approvalId, ...rest);
  }, [decide]);
}

// ------------------------------------------------------------- the thread

/**
 * What each drawn item belongs to while the merged thread is on screen: a
 * topic id, or "" for the main conversation's own messages. `null` when the
 * thread is not merged (another chat, no topics): nothing is marked then.
 */
let marks: WeakMap<object, string> | null = null;
/** The store each branch item answers to (its cards, its questions). */
const storeOfItem = new WeakMap<object, AgentChatStoreHook>();
/** A branch's non-turn item under an id of its own: ids like `u-12` repeat across sessions. */
const renamed = new WeakMap<object, TimelineItem>();

export function markOf(item: object | undefined): { topic: string; store?: AgentChatStoreHook } | null {
  if (!marks || !item) return null;
  const topic = marks.get(item);
  return topic === undefined ? null : { topic, store: storeOfItem.get(item) };
}

function itemTime(item: TimelineItem): number {
  return item.type === "turn" ? item.startedMs : item.tsMs;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function userText(item: TimelineItem): string {
  if (item.type !== "user") return "";
  return item.text.trim() || item.attachments.map((file) => file.name).join(", ");
}

/** The items after the last clear (`cleared` 0: every item). */
export function sinceClear(items: TimelineItem[], cleared: number): TimelineItem[] {
  return cleared ? items.filter((item) => itemTime(item) > cleared) : items;
}

/** How many answers a branch has given: a new one is a new reply. */
function replies(items: readonly TimelineItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.type !== "turn") continue;
    count += 1;
    for (const block of item.blocks) if (block.kind === "text") count += 1;
  }
  return count;
}

/**
 * The topic a routed message of the main conversation is in now (after a move
 * too). A question ("topic X or a new subject?") is in a topic once answered.
 */
function routedTopic(item: TimelineItem, overview: TopicsOverview): string | null {
  if (item.type !== "notice") return null;
  const messageId = str(item.data.message_id);
  if (item.kind === TOPIC_QUESTION_NOTICE) return overview.messages[messageId]?.topic_id ?? null;
  if (item.kind !== TOPIC_MESSAGE_NOTICE) return null;
  return overview.messages[messageId]?.topic_id ?? str(item.data.topic_id);
}

/** A question still waiting for the person's tap: shown whatever chip is selected. */
function pendingQuestion(item: TimelineItem, overview: TopicsOverview): boolean {
  return item.type === "notice" && item.kind === TOPIC_QUESTION_NOTICE && !overview.messages[str(item.data.message_id)];
}

/** The branch session a main-conversation notice's message went to, "" for none yet. */
function noticeSession(item: TimelineItem, overview: TopicsOverview): string {
  if (item.type !== "notice") return "";
  if (item.kind === TOPIC_MESSAGE_NOTICE || item.kind === TOPIC_MOVED_NOTICE) return str(item.data.branch_session);
  if (item.kind !== TOPIC_QUESTION_NOTICE) return "";
  // An answered question: the topic it went to, which may be a new one.
  const topicId = overview.messages[str(item.data.message_id)]?.topic_id;
  return overview.topics.find((topic) => topic.topic_id === topicId)?.session_id ?? "";
}

/** Per branch session, the texts of the person's messages the main conversation already shows. */
function shownByMain(items: readonly TimelineItem[], overview: TopicsOverview): Map<string, Map<string, NoticeItem[]>> {
  const out = new Map<string, Map<string, NoticeItem[]>>();
  for (const item of items) {
    if (item.type !== "notice") continue;
    const session = noticeSession(item, overview);
    const text = (item.text || str(item.data.text)).trim();
    if (!session || !text) continue;
    const texts = out.get(session) ?? new Map<string, NoticeItem[]>();
    const matches = texts.get(text) ?? [];
    matches.push(item);
    texts.set(text, matches);
    out.set(session, texts);
  }
  return out;
}

/** The `seq` of a person's message (its id is `u-<seq>`); 0 without one. */
function userSeq(item: TimelineItem): number {
  const match = /^u-(\d+)$/.exec(item.id);
  const seq = match ? Number(match[1]) : 0;
  // Without a seq the id carries a timestamp: no event to place.
  return seq > 0 && seq < 1e12 ? seq : 0;
}

/**
 * The topic each item of one chat session stands under: `fallback` (the
 * session's own topic, "" for the main conversation) outside every placed
 * exchange. A person's message inside a placement's range opens it; the turns
 * after it follow it; a result that comes back later (a background message)
 * follows the request it answers. Mirrors `attribute` in
 * `dodaios_kael/topics/service.py`.
 */
function placeItems(items: readonly TimelineItem[], sessionId: string, fallback: string, placements: readonly Placement[]): string[] {
  const spans = placements.filter((span) => span.session_id === sessionId);
  if (!spans.length) return items.map(() => fallback);
  const within = (seq: number) => spans.find((span) => seq >= span.from_seq && (span.to_seq === 0 || seq < span.to_seq));
  const byText = new Map(spans.map((span) => [span.text.trim(), span.topic_id]));
  let current = fallback;
  return items.map((item) => {
    if (item.type === "user") {
      const seq = userSeq(item);
      const span = seq ? within(seq) : undefined;
      if (span) current = span.topic_id;
      else if (item.origin === "background") current = byText.get(item.text.trim()) ?? fallback;
      else current = fallback;
    }
    return current;
  });
}

/** A branch's items as the merged thread draws them, each with the topic it stands under. */
function branchItems(
  topic: TopicCard,
  store: AgentChatStoreHook,
  alreadyShown: Map<string, NoticeItem[]> | undefined,
  placements: readonly Placement[],
  overview: TopicsOverview,
  shownInBranch: Set<NoticeItem>,
): { item: TimelineItem; topic: string }[] {
  const state = store.getState();
  const recorded = withoutBackgroundNotices(withoutAnsweredResults(state.timeline.items));
  const items = withOutbox(recorded, state.outbox, topic.session_id);
  const owners = placeItems(items, topic.session_id, topic.topic_id, placements);
  const matched = new Map<string, number>();
  const out: { item: TimelineItem; topic: string }[] = [];
  for (const [index, item] of items.entries()) {
    if (item.type === "user" && !item.origin) {
      const text = userText(item);
      const count = matched.get(text) ?? 0;
      const notice = alreadyShown?.get(text)?.[count];
      if (notice) {
        matched.set(text, count + 1);
        // The routing notice can be recorded after the turn starts. Draw
        // its labelled bubble where the branch actually received the prompt.
        // Questions and moves already have their own place in the main thread.
        if (notice.kind === TOPIC_MESSAGE_NOTICE) {
          shownInBranch.add(notice);
          out.push({
            item: { ...notice, tsMs: Math.min(notice.tsMs, item.tsMs) },
            topic: routedTopic(notice, overview) ?? owners[index],
          });
        }
        continue;
      }
    }
    let drawn: TimelineItem = item;
    if (item.type !== "turn") {
      drawn = renamed.get(item) ?? { ...item, id: `kt:${topic.topic_id}:${item.id}` };
      renamed.set(item, drawn);
    }
    out.push({ item: drawn, topic: owners[index] });
  }
  return out;
}

/** Lists each already in time order, merged into one; a list keeps its own order. */
function mergeByTime(lists: TimelineItem[][]): TimelineItem[] {
  const keyed: { at: number; list: number; index: number; item: TimelineItem }[] = [];
  lists.forEach((items, list) => {
    let floor = 0;
    items.forEach((item, index) => {
      floor = Math.max(itemTime(item) || 0, floor);
      keyed.push({ at: floor, list, index, item });
    });
  });
  keyed.sort((a, b) => a.at - b.at || a.list - b.list || a.index - b.index);
  return keyed.map((entry) => entry.item);
}

/** What each topic had answered when the person last saw it. */
const seen = new Map<string, number>();
/** The placements those counts were taken under: a reclassified answer is no new reply. */
let seenPlacements = "";

/**
 * The thread the main conversation shows: its own items, with every branch's
 * messages merged in by time, filtered to the selected chip. Any other chat
 * (an agent's, an archived one), or a conversation with no topics, is
 * returned as it is.
 */
export function useTopicThread(shippedItems: TimelineItem[], activeSessionId: string | null): TimelineItem[] {
  const overview = useTopicsStore((s) => s.overview);
  const filter = useTopicThreadStore((s) => s.filter);
  const onMain = Boolean(activeSessionId) && activeSessionId === overview.session_id;
  // A cleared conversation shows nothing from before the clear, topics or not.
  const cleared = onMain ? overview.cleared_ms ?? 0 : 0;
  const items = useMemo(() => sinceClear(shippedItems, cleared), [shippedItems, cleared]);
  const shownTopics = useMemo(() => topicsSinceClear(overview), [overview]);
  const merging = onMain && shownTopics.length > 0;
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const topicsKey = merging ? shownTopics.map((t) => `${t.session_id}:${t.state}:${t.updated_ms}`).join(" ") : "";

  // The branches' sessions, read live while they work, once otherwise.
  useEffect(() => {
    if (!merging) return;
    const now = Date.now();
    live.clear();
    const stops = shownTopics.map((topic) => {
      const sessionId = topic.session_id;
      if (isLive(topic, now)) live.add(sessionId);
      // A quiet branch already read stays as it is, without a socket.
      const wanted = live.has(sessionId) || branch(sessionId).store.getState().timeline.lastSeq === 0;
      const waits = wanted && quietHeld && !live.has(sessionId) && !branch(sessionId).connected;
      if (waits) postponed.add(sessionId); else postponed.delete(sessionId);
      const entry = wanted && !waits ? connect(sessionId) : branch(sessionId);
      const settle = () => {
        const state = entry.store.getState();
        // Read once: a quiet branch needs no socket after its transcript landed.
        // One whose reading was cut says it is open again before anything came.
        if (!live.has(sessionId) && !state.opening && state.timeline.lastSeq > 0 && !state.timeline.items.some((item) => item.type === "turn" && item.status === "running")) {
          disconnect(sessionId);
        }
      };
      settle();
      return entry.store.subscribe((state, prev) => {
        if (state.timeline.items !== prev.timeline.items || state.outbox !== prev.outbox) bump();
        if (state.opening !== prev.opening || state.timeline.items !== prev.timeline.items) settle();
      });
    });
    bump();
    return () => stops.forEach((stop) => stop());
    // `topicsKey` stands for the topics, their states and their activity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merging, topicsKey]);

  // Off the main conversation (or the page left): every socket closes; the
  // transcripts stay in their stores for the next visit.
  useEffect(() => {
    if (merging) return;
    postponed.clear();
    for (const sessionId of branches.keys()) disconnect(sessionId);
  }, [merging]);
  useEffect(() => () => {
    postponed.clear();
    for (const sessionId of branches.keys()) disconnect(sessionId);
  }, []);

  // A filter on a topic that is gone (or archived, on this device or another) shows everything again.
  useEffect(() => {
    if (filter && !overview.topics.some((topic) => topic.topic_id === filter && !topic.archived)) useTopicThreadStore.getState().setFilter(null);
  }, [filter, overview.topics]);

  const thread = useMemo(() => {
    void version;
    if (!merging) {
      marks = null;
      return { items, activity: new Map<string, number>(), placed: "" };
    }
    const next = new WeakMap<object, string>();
    const placements = overview.placements ?? [];
    const shown = shownByMain(items, overview);
    const shownInBranch = new Set<NoticeItem>();
    // The main conversation's own messages stand under a topic once placed there.
    const mainOwners = placeItems(items, overview.session_id, "", placements);
    const own: TimelineItem[] = [];
    for (const [index, item] of items.entries()) {
      const topic = routedTopic(item, overview) ?? mainOwners[index];
      if (filter && topic !== filter && !pendingQuestion(item, overview)) continue;
      next.set(item, topic);
      own.push(item);
    }
    const lists: TimelineItem[][] = [];
    const byTopic = new Map<string, TimelineItem[]>();
    const read: string[] = [];
    for (const topic of shownTopics) {
      const entry = branches.get(topic.session_id);
      if (!entry) continue;
      read.push(topic.topic_id);
      const list: TimelineItem[] = [];
      for (const { item, topic: owner } of branchItems(topic, entry.store, shown.get(topic.session_id), placements, overview, shownInBranch)) {
        if (cleared && itemTime(item) <= cleared) continue;
        const counted = byTopic.get(owner) ?? [];
        counted.push(item);
        byTopic.set(owner, counted);
        if (filter && owner !== filter) continue;
        next.set(item, owner);
        storeOfItem.set(item, entry.store);
        list.push(item);
      }
      if (list.length) lists.push(list);
    }
    const main = own.filter((item) => item.type !== "notice" || !shownInBranch.has(item));
    const activity = new Map(read.map((topicId) => [topicId, replies(byTopic.get(topicId) ?? [])]));
    const placed = placements.map((span) => `${span.message_id}:${span.topic_id}`).join(" ");
    marks = next;
    return { items: lists.length ? mergeByTime([main, ...lists]) : main, activity, placed };
  }, [items, merging, overview, shownTopics, cleared, filter, version]);

  // A reply that lands in a topic not on screen puts a dot on its chip.
  useEffect(() => {
    if (!merging) return;
    if (thread.placed !== seenPlacements) {
      // Messages were put under other topics: the counts move, nothing new landed.
      seenPlacements = thread.placed;
      for (const [topicId, count] of thread.activity) seen.set(topicId, count);
      return;
    }
    const unread = { ...useTopicThreadStore.getState().unread };
    let changed = false;
    for (const [topicId, count] of thread.activity) {
      const visible = filter === null || filter === topicId;
      const before = seen.get(topicId);
      if (visible || before === undefined) {
        seen.set(topicId, count);
        if (visible && unread[topicId]) {
          delete unread[topicId];
          changed = true;
        }
      } else if (count > before && !unread[topicId]) {
        unread[topicId] = true;
        changed = true;
      }
    }
    if (changed) useTopicThreadStore.setState({ unread });
  }, [thread, merging, filter]);

  return thread.items;
}
