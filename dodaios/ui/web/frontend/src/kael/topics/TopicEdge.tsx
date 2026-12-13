import { useCallback, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { AgentChatStoreProvider } from "@/components/agentchat/AgentChatStoreContext";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import type { AgentChatStoreHook } from "@/store/agentChat";
import { MoveChoices, useDismiss, wantsMoveMenu } from "./MoveMenu";
import { markOf, useTopicColours } from "./topicThread";
import { moveWrittenMessage, TopicRequestError, useTopicsStore } from "./topicsStore";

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
 * A message the person wrote, as the event `seq` of its chat (`u-<seq>`, kept
 * at the end of a branch item's merged id `kt:<topic>:u-<seq>`); `null` for
 * any other row (an answer, a notice, a result that came back, a message not
 * recorded yet).
 */
function personSeq(item: object | undefined): number | null {
  const it = record(item);
  if (!it || it.type !== "user" || it.origin || typeof it.id !== "string") return null;
  const match = /(?:^|:)u-(\d+)$/.exec(it.id);
  const seq = match ? Number(match[1]) : 0;
  // Without a seq the id carries a timestamp: no event to find.
  return seq > 0 && seq < 1e12 ? seq : null;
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
 * row of each run of a topic carries the topic's name as a heading.
 */
export function topicEdge(drawn: DrawnLike, node: ReactNode, rows?: readonly DrawnLike[]): ReactNode {
  const item = itemOf(drawn);
  const mark = markOf(item);
  if (!mark) return node;
  const runStart = rows ? runStarts(rows).has(drawn.id) : false;
  // A message the person wrote: a right click moves it to another topic. A
  // branch's message lives in that branch's session, the main conversation's
  // own in the main one.
  const seq = personSeq(item);
  const session = mark.store ? mark.store.getState().activeSessionId : useTopicsStore.getState().overview.session_id;
  const written = seq !== null && session ? { session, seq } : undefined;
  return <TopicRow key={drawn.id} topic={mark.topic} store={mark.store} runStart={runStart} written={written}>{node}</TopicRow>;
}

function TopicRow({ topic, store, runStart, written, children }: {
  topic: string;
  store?: AgentChatStoreHook;
  runStart: boolean;
  /** The person's message this row draws, by its chat and event seq. */
  written?: { session: string; seq: number };
  children: ReactNode;
}) {
  const colours = useTopicColours();
  const colour = topic ? colours.get(topic) : undefined;
  const title = useTopicsStore((s) => (topic ? s.overview.topics.find((card) => card.topic_id === topic)?.title : undefined));
  // The main conversation's own rows (no colour) never show a name.
  const named = colour && title ? { colour, title } : null;
  const [hovered, setHovered] = useState(false);
  const [moving, setMoving] = useState(false);
  const onContextMenu = written
    ? (event: MouseEvent) => {
      if (!wantsMoveMenu(event)) return;
      event.preventDefault();
      setMoving(true);
    }
    : undefined;
  const body = (
    <div
      data-testid="kael-topic-row"
      data-topic={topic || "main"}
      onContextMenu={onContextMenu}
      className="relative min-w-0 border-l-[3px] pl-3"
      // The main conversation's own messages stay neutral: the edge is there, unpainted, so nothing shifts.
      style={{ borderLeftColor: colour ?? "transparent" }}
    >
      {named && !runStart && (
        <>
          {hovered && <TopicName title={named.title} colour={named.colour} floating />}
          {/* The edge's hover zone: the gutter beside it and the edge itself,
              never the message. A tap on a touch screen toggles the name. */}
          <span
            aria-hidden
            data-testid="kael-topic-edge-hover"
            className="absolute inset-y-0 -left-5 w-[22px]"
            onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(true); }}
            onPointerLeave={(event) => { if (event.pointerType === "mouse") setHovered(false); }}
            onClick={() => setHovered((shown) => !shown)}
          />
        </>
      )}
      {children}
      {moving && written && <WrittenMoveMenu topic={topic} written={written} close={() => setMoving(false)} />}
    </div>
  );
  // The first row of a run carries the topic's name as a heading over the
  // edge, set horizontally and starting exactly where the edge starts.
  const row = named && runStart ? (
    <div className="min-w-0">
      <TopicName title={named.title} colour={named.colour} />
      {body}
    </div>
  ) : body;
  return store ? <AgentChatStoreProvider store={store}>{row}</AgentChatStoreProvider> : row;
}

/**
 * The topic's name, horizontal and left-aligned with the edge. As a run's
 * heading it sits in the flow just above the edge; on another row of the run
 * it floats over the row's top while the edge is hovered or tapped. A long
 * name ends in an ellipsis.
 */
function TopicName({ title, colour, floating = false }: { title: string; colour: string; floating?: boolean }) {
  return (
    <div
      aria-hidden
      data-testid="kael-topic-name"
      title={title}
      className={cn(
        "max-w-full select-none truncate text-[11px] font-medium leading-4 tracking-wide",
        floating
          ? "pointer-events-none absolute -left-[3px] bottom-full z-10 rounded-sm bg-background/90 pr-1.5"
          : "pb-0.5",
      )}
      style={{ color: colour }}
    >
      {title}
    </div>
  );
}

/**
 * The right-click menu of a message the person wrote: every open topic but
 * its own, or a new one (`MoveChoices`, the same list as its label's and the
 * question card's). An answered message is put there without running again
 * (`reclassify`); one still being answered says so and stays where it is.
 */
function WrittenMoveMenu({ topic, written, close }: { topic: string; written: { session: string; seq: number }; close: () => void }) {
  const t = useT();
  const refresh = useTopicsStore((s) => s.refresh);
  const box = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"" | "not_yet" | "failed">("");
  const dismiss = useCallback(() => close(), [close]);
  useDismiss(true, box, dismiss);
  const move = async (target: string, title = "") => {
    setBusy(true);
    setFailed("");
    try {
      await moveWrittenMessage(written.session, written.seq, target, title);
      await refresh();
      close();
    } catch (err) {
      setFailed(err instanceof TopicRequestError && err.status === 409 ? "not_yet" : "failed");
      setBusy(false);
    }
  };
  return (
    <div className="flex justify-end pt-1">
      <div ref={box} data-testid="kael-topic-context-move"
        className="flex w-full max-w-[min(100%,420px)] flex-col gap-2 rounded-xl border border-border bg-card p-2 text-sm shadow-sm">
        <MoveChoices current={topic} busy={busy} onMove={(target, title) => void move(target, title)} />
        {failed && (
          <p role="alert" className="px-2 text-xs text-destructive">
            {t(failed === "not_yet" ? "kael.topics.move_not_yet" : "kael.topics.move_failed")}
          </p>
        )}
      </div>
    </div>
  );
}
