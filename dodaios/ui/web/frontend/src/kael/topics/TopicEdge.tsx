import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { AgentChatStoreProvider } from "@/components/agentchat/AgentChatStoreContext";
import { fill, useT } from "@/i18n";
import { cn } from "@/lib/utils";
import type { AgentChatStoreHook } from "@/store/agentChat";
import { ReplyAction, replyText } from "./TopicReply";
import { markOf, toggleTopicFilter, useTopicColours } from "./topicThread";
import { useTopicsStore } from "./topicsStore";

/** How long a run's first row shows its topic's name once it comes into view. */
const NAME_HOLD_MS = 2_600;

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
 * The rows that open a run of one topic: the first marked row, and every
 * marked row whose topic differs from the marked row before it. Kept per rows
 * array, which the timeline builds again whenever its items change.
 */
const runStartsOf = new WeakMap<readonly DrawnLike[], Set<string>>();

function runStarts(rows: readonly DrawnLike[]): Set<string> {
  let starts = runStartsOf.get(rows);
  if (starts) return starts;
  starts = new Set();
  let previous: string | null = null;
  for (const drawn of rows) {
    const mark = markOf(itemOf(drawn));
    if (!mark) continue;
    if (mark.topic !== previous) starts.add(drawn.id);
    previous = mark.topic;
  }
  runStartsOf.set(rows, starts);
  return starts;
}

/**
 * Mark one row of the merged thread with its topic's colour (hook in
 * components/agentchat/AgentTimeline.tsx). A topic's row also answers to its
 * own session: its approval, question and credential cards act there. Rows
 * of any other timeline (an agent's chat, a side thread's answer) are drawn
 * as they are. `rows` is every row the timeline draws, in order: the first
 * row of each run of a topic shows the topic's name as it comes into view.
 * A click on the edge filters the thread to its topic, as its chip does; each
 * of the assistant's messages has a Reply (`TopicReply.tsx`).
 */
export function topicEdge(drawn: DrawnLike, node: ReactNode, rows?: readonly DrawnLike[]): ReactNode {
  const mark = markOf(itemOf(drawn));
  if (!mark) return node;
  const runStart = rows ? runStarts(rows).has(drawn.id) : false;
  return (
    <TopicRow key={drawn.id} rowId={drawn.id} topic={mark.topic} store={mark.store} runStart={runStart} reply={replyText(drawn)}>
      {node}
    </TopicRow>
  );
}

function TopicRow({ rowId, topic, store, runStart, reply, children }: { rowId: string; topic: string; store?: AgentChatStoreHook; runStart: boolean; reply: string; children: ReactNode }) {
  const t = useT();
  const colours = useTopicColours();
  const colour = topic ? colours.get(topic) : undefined;
  const title = useTopicsStore((s) => (topic ? s.overview.topics.find((card) => card.topic_id === topic)?.title : undefined));
  // The main conversation's own rows (no colour) never show a name.
  const named = colour && title ? { colour, title } : null;
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [flash, replay] = useNameFlash(ref, Boolean(named) && runStart);
  const row = (
    <div
      ref={ref}
      data-testid="kael-topic-row"
      data-topic={topic || "main"}
      className="relative min-w-0 border-l-[3px] pl-3"
      // The main conversation's own messages stay neutral: the edge is there, unpainted, so nothing shifts.
      style={{ borderLeftColor: colour ?? "transparent" }}
    >
      {named && (
        <>
          <TopicName title={named.title} colour={named.colour} shown={hovered || flash} />
          {/* The edge's hover zone: the gutter beside it and the edge itself,
              never the message (nor its text selection). A click filters the
              thread to the topic, as its chip does (again: every topic); it
              also shows the name a moment, on a touch screen too. The chips
              are the keyboard's way to the same filter. */}
          <span
            aria-hidden
            data-testid="kael-topic-edge-hover"
            title={fill(t("kael.topics.open_topic"), { title: named.title })}
            className="absolute inset-y-0 -left-5 w-[26px] cursor-pointer select-none"
            onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(true); }}
            onPointerLeave={() => setHovered(false)}
            onClick={() => {
              toggleTopicFilter(topic);
              replay();
            }}
          />
        </>
      )}
      {children}
      {reply && <ReplyAction rowId={rowId} topic={topic} text={reply} />}
    </div>
  );
  return store ? <AgentChatStoreProvider store={store}>{row}</AgentChatStoreProvider> : row;
}

/**
 * The topic's name, set vertically in the column's gutter just left of the
 * edge: out of the flow (nothing moves) and outside the message (no text is
 * covered), which holds on a phone too, where the gutter is all the room
 * there is. It fades in and out; a long name ends in an ellipsis.
 */
function TopicName({ title, colour, shown }: { title: string; colour: string; shown: boolean }) {
  return (
    <span
      aria-hidden
      data-testid="kael-topic-name"
      data-shown={shown ? "true" : undefined}
      title={title}
      className={cn(
        "pointer-events-none absolute right-[calc(100%+9px)] top-1 z-10 max-h-60 select-none overflow-hidden text-ellipsis whitespace-nowrap",
        "text-[11px] font-medium leading-none tracking-wide [writing-mode:vertical-rl]",
        "transition-opacity ease-out motion-reduce:transition-none",
        shown ? "opacity-90 duration-500" : "opacity-0 duration-700",
      )}
      style={{ color: colour }}
    >
      {title}
    </span>
  );
}

/**
 * Whether a run's first row shows its name now: each time the row comes into
 * view it shows for `NAME_HOLD_MS`, then fades. `replay` shows it again (a
 * tap on the edge). Without IntersectionObserver it shows once, on mount.
 */
function useNameFlash(ref: RefObject<HTMLElement | null>, enabled: boolean): [boolean, () => void] {
  const [flash, setFlash] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const show = useRef(() => {
    setFlash(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setFlash(false), NAME_HOLD_MS);
  }).current;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      show();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => { if (entries.some((entry) => entry.isIntersecting)) show(); },
      // In view: past the bottom fifth of the screen, so the name shows where the eye is.
      { rootMargin: "0px 0px -20% 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, ref, show]);
  return [flash, show];
}
