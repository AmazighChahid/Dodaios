import { useEffect, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronUp } from "lucide-react";
import { fill, useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { KAEL_CHAT_COLUMN } from "@/kael/layout/chatColumn";
import { useAgentChatStore } from "@/store/agentChat";
import { branchOf, useTopicsStore, type TopicCard, type TopicState } from "./topicsStore";

/** How often the cards are read again while a branch works, and otherwise. */
const BUSY_POLL_MS = 2_500;
const IDLE_POLL_MS = 10_000;
const FOLD_KEY = "kael.topics.folded.v1";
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

function readFolded(): boolean {
  try {
    return window.localStorage.getItem(FOLD_KEY) === "true";
  } catch {
    return false;
  }
}

/** Open the chat that carries a branch, or the main conversation again. */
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
 * views/HomeView.tsx). On the main conversation: one card per topic, one tap
 * opens its branch. In a branch: a header whose one tap goes back. Anywhere
 * else (an agent's chat, an archived chat), nothing.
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
  if (activeId === overview.session_id && overview.topics.length) return <TopicCards topics={overview.topics} />;
  return null;
}

/** The cards of the main conversation, folded to one row on demand. */
export function TopicCards({ topics }: { topics: TopicCard[] }) {
  const t = useT();
  const [folded, setFolded] = useState(readFolded);
  const toggle = () => {
    const next = !folded;
    try {
      window.localStorage.setItem(FOLD_KEY, String(next));
    } catch {
      /* storage unavailable: the choice lasts this visit */
    }
    setFolded(next);
  };
  const working = topics.filter((topic) => topic.state === "running").length;
  const waiting = topics.filter((topic) => topic.state === "waiting" || topic.state === "blocked").length;
  return (
    <section data-testid="kael-topics" aria-label={t("kael.topics.heading")} className={cn("mx-auto w-full shrink-0 px-3 sm:px-6", KAEL_CHAT_COLUMN, UNDER_BADGE)}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!folded}
        data-testid="kael-topics-toggle"
        className="flex w-full items-center gap-2 py-1 pr-10 text-left text-xs text-muted-foreground"
      >
        <span className="font-semibold uppercase tracking-wide">{fill(t("kael.topics.count"), { count: topics.length })}</span>
        {working > 0 && <span>· {fill(t("kael.topics.count_running"), { count: working })}</span>}
        {waiting > 0 && <span className="text-warning">· {fill(t("kael.topics.count_waiting"), { count: waiting })}</span>}
        {folded ? <ChevronDown aria-hidden className="ml-auto h-3.5 w-3.5" /> : <ChevronUp aria-hidden className="ml-auto h-3.5 w-3.5" />}
      </button>
      {!folded && (
        <ul className="mt-1 flex max-h-[38vh] flex-col gap-1.5 overflow-y-auto overscroll-contain pb-2">
          {topics.map((topic) => (
            <li key={topic.topic_id}>
              <button
                type="button"
                onClick={() => openConversation(topic.session_id)}
                title={t("kael.topics.open_hint")}
                data-testid="kael-topic-card"
                data-topic={topic.topic_id}
                className={cn(
                  "flex w-full min-w-0 flex-col gap-0.5 rounded-xl border border-border bg-card px-3 py-2 text-left",
                  "transition-colors hover:border-border-strong hover:bg-secondary active:bg-secondary",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground-strong">{topic.title}</span>
                  <TopicStateBadge state={topic.state} />
                </span>
                <span className="line-clamp-2 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">
                  {topic.last_line || t("kael.topics.no_answer")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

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
