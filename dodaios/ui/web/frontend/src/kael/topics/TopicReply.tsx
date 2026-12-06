/**
 * "Reply" on one of the assistant's messages in the merged thread, and the
 * "replying to" line it puts over the composer.
 *
 * Replying says which subject the next message is about: the composer's
 * topic tag (`TopicTag`) takes the answered message's topic, and the message
 * goes out with a quote of the one it answers, so the assistant knows what it
 * refers to (`installSend` in `topicThread.ts`).
 *
 * Hooks: `ReplyAction` from `TopicRow` (`TopicEdge.tsx`), `TopicReplyPreview`
 * in components/agentchat/AgentComposer.tsx (kael/HOOKS.md).
 */
import { useEffect, useRef, useState } from "react";
import { Reply, X } from "lucide-react";

import { useAgentChat } from "@/components/agentchat/AgentChatStoreContext";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { replyExcerpt, useTopicColours, useTopicThreadStore } from "./topicThread";
import { useTopicsStore } from "./topicsStore";

/** How long a tap on a touch screen keeps the row's Reply showing. */
const TOUCH_SHOW_MS = 5_000;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** The text blocks' texts of a turn, or of a turn's earlier part. */
function texts(blocks: unknown): string[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block) => {
    const entry = record(block);
    return entry?.kind === "text" && typeof entry.text === "string" && entry.text.trim() ? [entry.text] : [];
  });
}

/**
 * What a drawn row of the timeline says when it is one of the assistant's
 * messages: a turn (its closing words) or a turn's earlier part. Anything
 * else (the person's messages, cards, notices) has no Reply.
 */
export function replyText(drawn: { item?: unknown; row?: unknown }): string {
  const item = record(drawn.item);
  if (item) {
    if (item.type !== "turn") return "";
    const said = texts(item.blocks);
    return said[said.length - 1] ?? "";
  }
  const row = record(drawn.row);
  if (row?.kind !== "turn_part") return "";
  return texts(record(row.part)?.blocks).join("\n");
}

/** Put the caret in the front page composer, under the "replying to" line. */
function focusComposer(): void {
  const field = document.querySelector<HTMLElement>('.composer-chat-card [data-testid="composer-chip-field"]');
  field?.focus();
}

/**
 * The Reply action of one of the assistant's rows: shown while the mouse is
 * over the row (or the action has keyboard focus); on a touch screen, a tap
 * on the row shows it for a few seconds. It listens on its row (its parent
 * element), so the row needs nothing of its own.
 */
export function ReplyAction({ rowId, topic, text }: { rowId: string; topic: string; text: string }) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const [hovered, setHovered] = useState(false);
  const [touched, setTouched] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const row = ref.current?.parentElement;
    if (!row) return;
    const enter = (event: PointerEvent) => { if (event.pointerType === "mouse") setHovered(true); };
    const leave = () => setHovered(false);
    const up = (event: PointerEvent) => {
      if (event.pointerType === "mouse") return;
      // A selection being made is not a tap on the message.
      if (window.getSelection()?.toString()) return;
      setTouched(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setTouched(false), TOUCH_SHOW_MS);
    };
    row.addEventListener("pointerenter", enter);
    row.addEventListener("pointerleave", leave);
    row.addEventListener("pointerup", up);
    return () => {
      row.removeEventListener("pointerenter", enter);
      row.removeEventListener("pointerleave", leave);
      row.removeEventListener("pointerup", up);
      window.clearTimeout(timer.current);
    };
  }, []);

  const shown = hovered || touched;
  return (
    <button
      ref={ref}
      type="button"
      data-testid="kael-topic-reply"
      title={t("kael.topics.reply_hint")}
      onClick={(event) => {
        event.stopPropagation();
        useTopicThreadStore.getState().replyTo({ rowId, topic, excerpt: replyExcerpt(text) });
        setTouched(false);
        focusComposer();
      }}
      className={cn(
        "absolute -top-3 right-1 z-20 inline-flex h-7 items-center gap-1 rounded-full border border-border bg-card px-2.5",
        "text-xs font-medium text-muted-foreground shadow-sm transition-opacity duration-150",
        "hover:bg-secondary hover:text-foreground active:bg-secondary",
        "focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        shown ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      <Reply aria-hidden className="h-3.5 w-3.5" />
      {t("kael.topics.reply")}
    </button>
  );
}

/**
 * Over the composer, while a reply is set: the answered message's opening on
 * one line, edged with its topic's colour, and a cross that drops the reply
 * (the topic tag goes back to the selected chip). Only on the main
 * conversation, where the reply was taken.
 */
export function TopicReplyPreview() {
  const t = useT();
  const reply = useTopicThreadStore((s) => s.reply);
  const activeId = useAgentChat((s) => s.activeSessionId);
  const mainId = useTopicsStore((s) => s.overview.session_id);
  const colours = useTopicColours();
  if (!reply || !mainId || activeId !== mainId) return null;
  const colour = reply.topic ? colours.get(reply.topic) : undefined;
  return (
    <div data-testid="kael-reply-preview" className="flex min-w-0 items-center gap-2 px-3 pt-2.5">
      <div
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md border-l-[3px] bg-secondary/60 py-1 pl-2 pr-1 text-xs"
        style={{ borderLeftColor: colour ?? "var(--border-strong, currentColor)" }}
      >
        <Reply aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium text-foreground">{t("kael.topics.replying_to")}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={reply.excerpt}>{reply.excerpt}</span>
        <button
          type="button"
          onClick={() => useTopicThreadStore.getState().clearReply()}
          aria-label={t("kael.topics.reply_cancel")}
          title={t("kael.topics.reply_cancel")}
          data-testid="kael-reply-cancel"
          className={cn(
            "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground",
            "hover:bg-border hover:text-foreground active:bg-border",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
