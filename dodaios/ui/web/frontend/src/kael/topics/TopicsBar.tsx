import { useEffect } from "react";
import { ArrowLeft, Eraser, X } from "lucide-react";
import { fill, useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { KAEL_CHAT_COLUMN } from "@/kael/layout/chatColumn";
import { freshStartLead } from "@/lib/agentChatApi";
import { useAgentChatStore } from "@/store/agentChat";
import { clearKaelConversation } from "./ClearConversation";
import { branchOf, useTopicsStore, type TopicCard, type TopicState } from "./topicsStore";
import { toggleTopicFilter, useTopicColours, useTopicThreadStore } from "./topicThread";

/** How often the cards are read again while a branch works, and otherwise. */
const BUSY_POLL_MS = 2_500;
const IDLE_POLL_MS = 10_000;
/** Clear of the assistant's badge, which stands over the top of the conversation. */
const UNDER_BADGE = "pt-[72px]";

const STATE_DOT: Record<TopicState, string> = {
  running: "bg-primary animate-pulse motion-reduce:animate-none",
  waiting: "bg-warning",
  blocked: "bg-destructive",
  done: "bg-success",
};

const STATE_TEXT: Record<TopicState, string> = {
  running: "text-primary",
  waiting: "text-warning",
  blocked: "text-destructive",
  done: "text-muted-foreground",
};

/** Open a chat: the main conversation again, from a branch opened on its own. */
export function openConversation(sessionId: string): void {
  useAgentChatStore.getState().openSession(sessionId);
}

/** A branch's state: a dot and its word. */
export function TopicStateBadge({ state }: { state: TopicState }) {
  const t = useT();
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-xs font-medium", STATE_TEXT[state])} data-state={state}>
      <span aria-hidden className={cn("h-2 w-2 rounded-full", STATE_DOT[state])} />
      {t(`kael.topics.state_${state}`)}
    </span>
  );
}

/**
 * The topic branches above the assistant's conversation (hook in
 * views/HomeView.tsx). On the main conversation: the topic chips that filter
 * its one thread, where every branch's messages stand (`topicThread.ts`). A
 * branch opened on its own (an old link): a header whose one tap goes back.
 * Anywhere else (an agent's chat, an archived chat), nothing.
 */
export function TopicsBar({ enabled }: { enabled: boolean }) {
  const activeId = useAgentChatStore((s) => s.activeSessionId);
  // A new item in the open chat (a routed message, an answer) is a reason to read again.
  const items = useAgentChatStore((s) => s.timeline.items.length);
  const running = useAgentChatStore((s) => s.activeSession?.running === true);
  const overview = useTopicsStore((s) => s.overview);
  const refresh = useTopicsStore((s) => s.refresh);
  const busy = overview.topics.some((topic) => topic.state === "running");

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh, activeId, items, running]);
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => void refresh(), busy ? BUSY_POLL_MS : IDLE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, refresh, busy]);

  if (!enabled || !activeId) return null;
  const branch = branchOf(overview, activeId);
  if (branch) return <BranchHeader branch={branch} mainId={overview.session_id} />;
  if (activeId !== overview.session_id) return null;
  // An archived topic has no chip; its messages stay in the thread (until a clear).
  const shown = overview.topics.filter((topic) => !topic.archived);
  return shown.length ? <TopicChips topics={shown} /> : null;
}

/**
 * The topic chips over the merged thread: one per topic, in its colour. A tap
 * shows only that topic's messages (and sends the composer's next message
 * straight into it); a second tap, or "All", shows every message again. A dot
 * on a chip: a reply landed in that topic while it was not shown. The cross on
 * a chip (on hover or keyboard focus, and always on the selected chip, so a
 * touch screen reaches it) archives the topic: the chip goes, on every device.
 * The eraser at the end clears the whole conversation, once confirmed
 * (`ClearConversation.tsx`, the same as `/clear`).
 */
export function TopicChips({ topics }: { topics: TopicCard[] }) {
  const t = useT();
  const filter = useTopicThreadStore((s) => s.filter);
  const unread = useTopicThreadStore((s) => s.unread);
  const colours = useTopicColours();
  // The order the colours were given in: a chip does not jump when its topic moves.
  const ordered = [...topics].sort((a, b) => a.created_ms - b.created_ms || a.topic_id.localeCompare(b.topic_id));
  const selected = filter ? topics.find((topic) => topic.topic_id === filter) : undefined;
  const archive = (topicId: string) => {
    // Its chip goes at once: the thread shows every topic again rather than an empty filter.
    if (useTopicThreadStore.getState().filter === topicId) useTopicThreadStore.getState().setFilter(null);
    void useTopicsStore.getState().archive(topicId);
  };
  return (
    <section data-testid="kael-topics" aria-label={t("kael.topics.heading")} className={cn("mx-auto w-full shrink-0 px-3 sm:px-6", KAEL_CHAT_COLUMN, UNDER_BADGE)}>
      <div role="toolbar" aria-label={t("kael.topics.filter_hint")} className="flex items-center gap-1.5 overflow-x-auto overscroll-contain pb-1.5 pr-10 [scrollbar-width:none]">
        <button
          type="button"
          onClick={() => useTopicThreadStore.getState().setFilter(null)}
          aria-pressed={filter === null}
          data-testid="kael-topic-chip-all"
          className={cn(CHIP, filter === null ? CHIP_ON : CHIP_OFF)}
        >
          {t("kael.topics.all")}
        </button>
        {ordered.map((topic) => {
          const on = filter === topic.topic_id;
          const colour = colours.get(topic.topic_id);
          return (
            <span key={topic.topic_id} className="group relative inline-flex shrink-0">
              <button
                type="button"
                onClick={() => toggleTopicFilter(topic.topic_id)}
                aria-pressed={on}
                title={`${topic.title} · ${t(`kael.topics.state_${topic.state}`)}${topic.last_line ? `\n${topic.last_line}` : ""}`}
                data-testid="kael-topic-chip"
                data-topic={topic.topic_id}
                data-state={topic.state}
                className={cn(CHIP, "relative max-w-[220px]", on ? cn(CHIP_ON, "pr-8") : CHIP_OFF)}
                style={on ? { borderColor: colour, boxShadow: `inset 0 0 0 1px ${colour}` } : undefined}
              >
                <span
                  aria-hidden
                  className={cn("h-2.5 w-2.5 shrink-0 rounded-full", topic.state === "running" && "animate-pulse motion-reduce:animate-none")}
                  style={{ backgroundColor: colour }}
                />
                <span className="min-w-0 truncate">{topic.title}</span>
                {(topic.state === "waiting" || topic.state === "blocked") && (
                  <span aria-hidden className={cn("h-1.5 w-1.5 shrink-0 rounded-full", STATE_DOT[topic.state])} />
                )}
                {unread[topic.topic_id] && !on && (
                  <span
                    data-testid="kael-topic-unread"
                    className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-background bg-primary"
                  >
                    <span className="sr-only">{t("kael.topics.new_reply")}</span>
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => archive(topic.topic_id)}
                aria-label={fill(t("kael.topics.archive"), { title: topic.title })}
                title={t("kael.topics.archive_hint")}
                data-testid="kael-topic-archive"
                data-topic={topic.topic_id}
                className={cn(
                  "absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full",
                  "bg-secondary text-muted-foreground transition-opacity hover:bg-border hover:text-foreground-strong active:bg-border",
                  "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  // Hidden until hover (only where there is one: a tap never leaves it stuck) or keyboard focus.
                  on
                    ? "opacity-100"
                    : "pointer-events-none opacity-0 focus-visible:pointer-events-auto [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100",
                )}
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            </span>
          );
        })}
        <button
          type="button"
          onClick={() => void clearKaelConversation(freshStartLead)}
          aria-label={t("kael.clear.menu")}
          title={t("kael.clear.menu_hint")}
          data-testid="kael-clear-all"
          className={cn(CHIP, CHIP_OFF, "ml-auto px-2.5")}
        >
          <Eraser aria-hidden className="h-3.5 w-3.5" />
          <span className="max-sm:sr-only">{t("kael.clear.menu")}</span>
        </button>
      </div>
      {selected && (
        <p data-testid="kael-topic-target" className="flex items-center gap-1.5 pb-1 text-xs text-muted-foreground">
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colours.get(selected.topic_id) }} />
          <span className="min-w-0 truncate">{fill(t("kael.topics.sending_to"), { title: selected.title })}</span>
          <TopicStateBadge state={selected.state} />
        </p>
      )}
    </section>
  );
}

const CHIP = cn(
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
);
const CHIP_ON = "border-border-strong bg-secondary text-foreground-strong";
const CHIP_OFF = "border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground active:bg-secondary";

/** Inside a branch: its title and state, and the one tap back to the main conversation. */
export function BranchHeader({ branch, mainId }: { branch: TopicCard; mainId: string }) {
  const t = useT();
  return (
    <div data-testid="kael-branch-header" className={cn("mx-auto flex w-full shrink-0 items-center gap-2 px-3 pb-1 pr-12 sm:px-6", KAEL_CHAT_COLUMN, UNDER_BADGE)}>
      <button
        type="button"
        onClick={() => openConversation(mainId)}
        data-testid="kael-branch-back"
        className={cn(
          "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-sm font-medium",
          "text-foreground transition-colors hover:bg-secondary active:bg-secondary",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        <ArrowLeft aria-hidden className="h-4 w-4" />
        {t("kael.topics.back")}
      </button>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground-strong">{branch.title}</span>
      <TopicStateBadge state={branch.state} />
    </div>
  );
}
