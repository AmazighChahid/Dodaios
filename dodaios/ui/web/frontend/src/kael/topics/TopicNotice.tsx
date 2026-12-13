import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { CornerDownRight, Filter, HelpCircle, Plus } from "lucide-react";
import type { NoticeItem, TimelineItem } from "@/components/agentchat/reduce";
import { OWN_NOTICE_KINDS } from "@/components/agentchat/backgroundLine";
import { OWN_BUBBLE } from "@/components/agentchat/LeadReply";
import { useOwnBubble } from "@/kael/sharedlook/documentLook";
import { fill, useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { toggleTopicFilter, useTopicColours, useTopicThreadStore } from "./topicThread";
import {
  answerTopicQuestion,
  moveTopicMessage,
  openTopicsExcept,
  TOPIC_MESSAGE_NOTICE,
  TOPIC_MOVED_NOTICE,
  TOPIC_MOVED_OUT_NOTICE,
  TOPIC_QUESTION_NOTICE,
  useTopicsStore,
} from "./topicsStore";

const KINDS = new Set([TOPIC_MESSAGE_NOTICE, TOPIC_MOVED_NOTICE, TOPIC_MOVED_OUT_NOTICE, TOPIC_QUESTION_NOTICE]);

// The timeline draws these itself (TopicNotice): they never fold into a
// "N updates from ..." background line. Registered here, where the timeline's
// hook imports this module, so no upstream list is edited.
for (const kind of KINDS) (OWN_NOTICE_KINDS as Set<string>).add(kind);

/** A notice of the topic branches (hook in components/agentchat/AgentTimeline.tsx). */
export function isTopicNotice(item: TimelineItem): boolean {
  return item.type === "notice" && KINDS.has(item.kind);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * How a topic notice reads in the merged thread: a routed message is the
 * person's own bubble with the label of its topic (a tap on the label, or a
 * right click on the bubble, moves it); a message moved out of a topic is one
 * line saying where it went. The "moved" record only updates the label. A
 * question ("topic X or a new subject?") is the bubble with two one-tap
 * answers, then every other open topic to pick instead (the same list as the
 * move menu), and becomes a routed message once answered.
 */
export function TopicNotice({ item }: { item: NoticeItem }) {
  if (item.kind === TOPIC_MESSAGE_NOTICE) return <RoutedMessage item={item} />;
  if (item.kind === TOPIC_QUESTION_NOTICE) return <TopicQuestion item={item} />;
  if (item.kind === TOPIC_MOVED_OUT_NOTICE) return <MovedOut item={item} />;
  return null;
}

function MovedOut({ item }: { item: NoticeItem }) {
  const t = useT();
  const target = str(item.data.topic_id);
  return (
    <p data-message-id={item.id} data-testid="kael-topic-moved-out" className="flex items-center justify-center gap-1.5 py-1 text-xs text-muted-foreground">
      <CornerDownRight aria-hidden className="h-3.5 w-3.5" />
      <span className="min-w-0 truncate">{fill(t("kael.topics.moved_out"), { text: item.text.slice(0, 60) })}</span>
      {target && (
        <button type="button" onClick={() => toggleTopicFilter(target)} className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline">
          {str(item.data.title)}
        </button>
      )}
    </p>
  );
}

function TopicQuestion({ item }: { item: NoticeItem }) {
  const t = useT();
  // The person's bubble in the timeline's look, the same as their other messages.
  const ownBubble = useOwnBubble(OWN_BUBBLE);
  const questionId = str(item.data.question_id);
  const overview = useTopicsStore((s) => s.overview);
  const refresh = useTopicsStore((s) => s.refresh);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (overview.messages[questionId]) return <RoutedMessage item={item} />;

  const title = str(item.data.title);
  const suggested = str(item.data.topic_id);
  // Every other open topic, after the suggested one and "new subject".
  const others = openTopicsExcept(overview, suggested);
  const waitS = typeof item.data.wait_s === "number" ? item.data.wait_s : 600;
  const answer = async (choice: "topic" | "new", topicId = "") => {
    setBusy(true);
    setFailed(false);
    try {
      await answerTopicQuestion(questionId, choice, topicId);
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const choice = cn(
    "max-w-full truncate rounded-full border border-border px-3 py-2 text-sm font-medium",
    "hover:bg-secondary active:bg-secondary disabled:opacity-50",
  );

  return (
    <div className="flex min-w-0 flex-col items-end gap-1" data-message-id={item.id} data-testid="kael-topic-question">
      <div className={cn("text-[15px] leading-[23px] [overflow-wrap:anywhere]", ownBubble)}>{item.text}</div>
      <div role="group" className="flex w-full max-w-[min(100%,420px)] flex-col gap-2 rounded-xl border border-border bg-card p-2.5 text-sm shadow-sm">
        <p className="flex items-start gap-1.5 font-medium">
          <HelpCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0">{fill(t("kael.topics.ask_question"), { title })}</span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" disabled={busy} onClick={() => void answer("topic")} data-testid="kael-topic-answer-topic"
            className={cn(choice, "inline-flex items-center gap-1.5")}>
            <MoveDot topicId={suggested} />
            <span className="min-w-0 truncate">{title}</span>
          </button>
          <button type="button" disabled={busy} onClick={() => void answer("new")} data-testid="kael-topic-answer-new"
            className={cn(choice, "inline-flex items-center gap-1 border-dashed")}>
            <Plus aria-hidden className="h-3.5 w-3.5" />
            {t("kael.topics.ask_new")}
          </button>
        </div>
        {others.length > 0 && (
          <div data-testid="kael-topic-answer-others" className="flex flex-col gap-1.5">
            <p className="text-xs text-muted-foreground">{t("kael.topics.ask_other")}</p>
            <ul className="flex flex-wrap gap-1.5">
              {others.map((card) => (
                <li key={card.topic_id} className="min-w-0 max-w-full">
                  <button type="button" disabled={busy} onClick={() => void answer("topic", card.topic_id)}
                    data-testid="kael-topic-answer-other" data-topic={card.topic_id}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary active:bg-secondary disabled:opacity-50">
                    <MoveDot topicId={card.topic_id} />
                    <span className="min-w-0 truncate">{card.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{fill(t("kael.topics.ask_default"), { title, minutes: String(Math.round(waitS / 60)) })}</p>
        {failed && <p role="alert" className="text-xs text-destructive">{t("kael.topics.ask_failed")}</p>}
      </div>
    </div>
  );
}

function RoutedMessage({ item }: { item: NoticeItem }) {
  const t = useT();
  // The person's bubble in the timeline's look, the same as their other messages.
  const ownBubble = useOwnBubble(OWN_BUBBLE);
  const messageId = str(item.data.message_id);
  const overview = useTopicsStore((s) => s.overview);
  const refresh = useTopicsStore((s) => s.refresh);
  const where = overview.messages[messageId];
  const topicId = where?.topic_id ?? str(item.data.topic_id);
  const topic = overview.topics.find((card) => card.topic_id === topicId);
  const title = topic?.title ?? where?.title ?? str(item.data.title);
  const colour = useTopicColours().get(topicId);
  const filter = useTopicThreadStore((s) => s.filter);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const move = async (targetId: string, newTitle = "") => {
    setBusy(true);
    setFailed(false);
    try {
      await moveTopicMessage(messageId, targetId, newTitle);
      setOpen(false);
      setNaming(false);
      setName("");
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const submitNew = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) void move("", name.trim());
  };
  // An archived topic takes nothing new: not a place to move a message to.
  const others = openTopicsExcept(overview, topicId);
  // The message's own context menu: the move menu, not the browser's.
  const onContextMenu = (event: MouseEvent) => {
    if (window.getSelection()?.toString()) return; // copying a selection keeps the browser's menu
    event.preventDefault();
    setOpen(true);
  };
  // A click elsewhere, or Escape, closes the menu.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div ref={box} className="flex min-w-0 flex-col items-end gap-1" data-message-id={item.id} data-testid="kael-topic-message" data-topic={topicId}>
      <div onContextMenu={onContextMenu} className={cn("text-[15px] leading-[23px] [overflow-wrap:anywhere]", ownBubble)}>{item.text}</div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title={t("kael.topics.label_hint")}
        data-testid="kael-topic-label"
        className={cn(
          "inline-flex max-w-[80%] items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs",
          "text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground active:bg-secondary",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colour }} />
        <span className="min-w-0 truncate font-medium">{title}</span>
      </button>
      {open && (
        <div data-testid="kael-topic-move" className="flex w-full max-w-[min(100%,420px)] flex-col gap-2 rounded-xl border border-border bg-card p-2 text-sm shadow-sm">
          {topic && filter !== topic.topic_id && (
            <button type="button" onClick={() => { toggleTopicFilter(topic.topic_id); setOpen(false); }} data-testid="kael-topic-open"
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left font-medium hover:bg-secondary">
              <Filter aria-hidden className="h-4 w-4 shrink-0" />
              <span className="min-w-0 truncate">{fill(t("kael.topics.open_topic"), { title })}</span>
            </button>
          )}
          {others.length > 0 && <p className="px-2 text-xs text-muted-foreground">{t("kael.topics.move_to")}</p>}
          <div className="flex flex-wrap gap-1.5 px-1">
            {others.map((card) => (
              <button key={card.topic_id} type="button" disabled={busy} onClick={() => void move(card.topic_id)}
                data-testid="kael-topic-move-to" data-topic={card.topic_id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary disabled:opacity-50">
                <MoveDot topicId={card.topic_id} />
                <span className="min-w-0 truncate">{card.title}</span>
              </button>
            ))}
            {!naming && (
              <button type="button" disabled={busy} onClick={() => setNaming(true)} data-testid="kael-topic-new"
                className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary disabled:opacity-50">
                <Plus aria-hidden className="h-3.5 w-3.5" />
                {t("kael.topics.new_topic")}
              </button>
            )}
          </div>
          {naming && (
            <form onSubmit={submitNew} className="flex items-center gap-1.5 px-1">
              <input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={80}
                placeholder={t("kael.topics.new_topic_placeholder")} data-testid="kael-topic-new-title"
                className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-base sm:text-sm" />
              <button type="submit" disabled={busy || !name.trim()} data-testid="kael-topic-new-create"
                className="h-9 shrink-0 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:opacity-50">
                {t("kael.topics.move")}
              </button>
            </form>
          )}
          {failed && <p role="alert" className="px-2 text-xs text-destructive">{t("kael.topics.move_failed")}</p>}
        </div>
      )}
    </div>
  );
}

function MoveDot({ topicId }: { topicId: string }) {
  const colour = useTopicColours().get(topicId);
  return <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colour }} />;
}
