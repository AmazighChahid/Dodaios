import type { TimelineItem } from "@/components/agentchat/reduce";
import { TOPIC_MESSAGE_NOTICE } from "@/kael/topics/topicsStore";

/**
 * The composer's message history: what the person sent in the open chat, oldest
 * first, so the arrow keys can walk back through it the way a terminal does.
 *
 * Read from the timeline, not stored: a message sent from another device, or
 * before a reload, is in it too. Nobody-typed turns (a chat command's own
 * turn, a late result, the team engine waking a lead, an agent writing into a
 * coding thread) are left out. A message the topic branches routed away from
 * the main conversation is still the person's, so its notice counts.
 */
export function sentMessages(items: readonly TimelineItem[]): string[] {
  const sent: string[] = [];
  for (const item of items) {
    let text = "";
    if (item.type === "user") {
      if (item.origin || item.teamEvent || item.author) continue;
      text = item.text;
    } else if (item.type === "notice" && item.kind === TOPIC_MESSAGE_NOTICE) {
      text = item.text;
    }
    if (!text.trim() || sent[sent.length - 1] === text) continue;
    sent.push(text);
  }
  return sent;
}

/** Where the person is in the history: the entry on screen, and the draft it replaced. */
export interface Browse {
  /** Index into the history of the entry the box shows. */
  index: number;
  /** What was in the box before the first Up, given back by the Down past the newest entry. */
  stash: string;
  /** The text the walk last put in the box: any other text means the person edited it. */
  shown: string;
}

export type Direction = "up" | "down";

/**
 * One step of the walk. Returns the text to put in the box and the new state,
 * or null when the key has nothing to do (no history, already on the oldest
 * entry going up, not walking going down): the caret then moves as usual.
 */
export function stepHistory(
  browse: Browse | null,
  history: readonly string[],
  current: string,
  direction: Direction,
): { browse: Browse | null; text: string } | null {
  // An edited entry is a new draft: the walk starts again from the newest.
  const walk = browse && browse.shown === current && browse.index < history.length ? browse : null;
  if (direction === "up") {
    if (history.length === 0) return null;
    if (!walk) {
      const text = history[history.length - 1];
      return { browse: { index: history.length - 1, stash: current, shown: text }, text };
    }
    if (walk.index === 0) return null;
    const text = history[walk.index - 1];
    return { browse: { ...walk, index: walk.index - 1, shown: text }, text };
  }
  if (!walk) return null;
  if (walk.index === history.length - 1) return { browse: null, text: walk.stash };
  const text = history[walk.index + 1];
  return { browse: { ...walk, index: walk.index + 1, shown: text }, text };
}

/**
 * Whether the caret sits where this arrow would leave the box: on the first
 * line going up, the last going down. A line that wraps counts by what is
 * drawn, so Up in the middle of a long paragraph still moves the caret up a
 * row; without layout (a test), the text's own line breaks decide.
 */
export function caretAtEdge(root: HTMLElement, text: string, caret: number, direction: Direction): boolean {
  const onEdgeLine = direction === "up" ? !text.slice(0, caret).includes("\n") : !text.slice(caret).includes("\n");
  if (!onEdgeLine) return false;
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return true;
  if (!selection.isCollapsed) return false;
  const rect = selection.getRangeAt(0).getClientRects?.()[0];
  if (!rect) return true;
  const style = root.ownerDocument.defaultView?.getComputedStyle(root);
  if (!style) return true;
  const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 16) * 1.4;
  const box = root.getBoundingClientRect();
  if (direction === "up") {
    const firstLineTop = box.top + (parseFloat(style.paddingTop) || 0) - root.scrollTop;
    return rect.top < firstLineTop + lineHeight / 2;
  }
  const lastLineBottom = box.top - root.scrollTop + root.scrollHeight - (parseFloat(style.paddingBottom) || 0);
  return rect.bottom > lastLineBottom - lineHeight / 2;
}
