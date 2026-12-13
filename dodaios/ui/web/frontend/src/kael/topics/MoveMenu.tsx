/**
 * The one way a message changes topic in the merged thread: every open topic
 * but the one it stands under, then "New topic" with its name. The label of a
 * routed message (`TopicNotice.tsx`) and the right click on any message of
 * the person (`TopicEdge.tsx`) both draw this list, read from
 * `openTopicsExcept`, the same list as the question card's.
 */
import { useEffect, useState, type FormEvent, type RefObject } from "react";
import { Plus } from "lucide-react";
import { useT } from "@/i18n";
import { useTopicColours } from "./topicThread";
import { openTopicsExcept, useTopicsStore } from "./topicsStore";

/** A topic's colour as a dot. */
export function MoveDot({ topicId }: { topicId: string }) {
  const colour = useTopicColours().get(topicId);
  return <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colour }} />;
}

/**
 * The move choices for a message under `current` ("" for the main
 * conversation): `onMove(topicId)` for an open topic, `onMove("", title)` for
 * a new one.
 */
export function MoveChoices({ current, busy, onMove }: { current: string; busy: boolean; onMove: (topicId: string, title?: string) => void }) {
  const t = useT();
  const overview = useTopicsStore((s) => s.overview);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  // An archived topic takes nothing new: not a place to move a message to.
  const others = openTopicsExcept(overview, current);
  const submitNew = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) onMove("", name.trim());
  };
  return (
    <>
      {others.length > 0 && <p className="px-2 text-xs text-muted-foreground">{t("kael.topics.move_to")}</p>}
      <div className="flex flex-wrap gap-1.5 px-1">
        {others.map((card) => (
          <button key={card.topic_id} type="button" disabled={busy} onClick={() => onMove(card.topic_id)}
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
    </>
  );
}

/** While `open`: a click outside `box`, or Escape, calls `close`. */
export function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open, box, close]);
}

/** Right click on a message: the move menu, unless the person is copying a selection. */
export function wantsMoveMenu(event: { defaultPrevented: boolean }): boolean {
  if (event.defaultPrevented) return false; // a nearer menu (a routed message's) took it
  return !window.getSelection()?.toString();
}
