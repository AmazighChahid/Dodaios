import { createContext, useContext, useMemo, type ReactNode } from "react";

import { waitsOnCard, type TextBlock, type TimelineItem, type TurnBlock, type TurnItem } from "@/components/agentchat/reduce";

/**
 * Final answers only, in the assistant's conversation.
 *
 * The person reads the assistant's chat on a phone, and the work behind a
 * turn buried its answers: the model's reasoning ("Waiting for agents",
 * "Agent replies received"), the tool rows, "Ran commands", the messages it
 * wrote between two steps, and the "Working 1m 30s · 1.7k tokens" line. Here
 * every turn of that conversation shows only:
 *
 * - its final reply (the last thing it wrote), once the turn is over;
 * - while it runs, the typing dots and nothing else (no steps, no time, no
 *   token count), also while it only waits for work it sent out;
 * - a card that waits for the person (an approval, an open question, a
 *   credential), running or not;
 * - for a failed turn, its error as one quiet line, without the narration
 *   that came before it.
 *
 * Topic branches merged into the thread (kael/topics) are drawn by the same
 * timeline, so they follow the same rule.
 *
 * Hooks (kael/HOOKS.md): `<FinalOnly>` around the assistant's timeline in
 * components/home/ChatStage.tsx; `useFinalOnlyItems` at the top of
 * components/agentchat/AgentTimeline.tsx (the turns' blocks, before the
 * conversation look places a turn's messages by time); `useFinalOnlyTrace`
 * in `TurnTrace` of components/agentchat/WorkTrace.tsx (the trace's
 * messenger mode, whichever look the timeline draws: it hides the reasoning,
 * the steps, the figures, and shows the dots).
 */
const FinalOnlyContext = createContext(false);

/** Turns the rule on for the timelines inside (and their side threads); `on` false leaves any rule from above. */
export function FinalOnly({ on, children }: { on: boolean; children: ReactNode }) {
  const above = useContext(FinalOnlyContext);
  return <FinalOnlyContext.Provider value={on || above}>{children}</FinalOnlyContext.Provider>;
}

export function useFinalOnly(): boolean {
  return useContext(FinalOnlyContext);
}

/** A card that waits for the person: an approval not yet decided, an open question, a credential to give. */
function waitsForPerson(block: TurnBlock): boolean {
  return block.kind === "tool" && ((block.approval != null && block.approval.decision === null) || waitsOnCard(block));
}

/** The turn's final reply: its last words, once it is over. A failed turn has none: its error says what happened. */
function finalReply(turn: TurnItem): TextBlock | null {
  if (turn.status === "running" || turn.status === "error") return null;
  for (let i = turn.blocks.length - 1; i >= 0; i--) {
    const block = turn.blocks[i];
    if (block.kind === "text" && block.text.trim()) return block;
  }
  return null;
}

/** The blocks a turn keeps under the rule, in their order. */
export function finalBlocks(turn: TurnItem): TurnBlock[] {
  const reply = finalReply(turn);
  const kept = turn.blocks.filter((block) => block === reply || waitsForPerson(block));
  return kept.length === turn.blocks.length ? turn.blocks : kept;
}

/** Each turn as drawn under the rule, per turn object (turns are replaced, never changed in place). */
const shownTurn = new WeakMap<TurnItem, TurnItem>();
/** The turn a drawn turn stands for: what kael/topics marked with its topic and its session. */
const sourceTurn = new WeakMap<object, TurnItem>();

function finalTurn(turn: TurnItem): TurnItem {
  const cached = shownTurn.get(turn);
  if (cached) return cached;
  const blocks = finalBlocks(turn);
  // A turn that only waits for work it sent out still shows the dots.
  const waiting = turn.status === "running" && (turn.waitingOn?.length ?? 0) > 0;
  const shown = blocks === turn.blocks && !waiting ? turn : { ...turn, blocks, ...(waiting ? { waitingOn: [] } : {}) };
  shownTurn.set(turn, shown);
  if (shown !== turn) sourceTurn.set(shown, turn);
  return shown;
}

/** The item a drawn item stands for, when the rule redrew it; `undefined` for an item drawn as it is. */
export function finalOnlySource(item: object): object | undefined {
  return sourceTurn.get(item);
}

/** The timeline's items under the rule, when it is on; the same array otherwise. */
export function useFinalOnlyItems(items: TimelineItem[]): TimelineItem[] {
  const on = useFinalOnly();
  return useMemo(() => {
    if (!on) return items;
    let changed = false;
    const out = items.map((item) => {
      if (item.type !== "turn") return item;
      const shown = finalTurn(item);
      if (shown !== item) changed = true;
      return shown;
    });
    return changed ? out : items;
  }, [items, on]);
}

/** What `TurnTrace` passes on to the trace that this rule changes. */
interface TraceLookProps {
  messenger?: boolean;
  companion?: boolean;
  face?: ReactNode;
  extras?: unknown;
}

/**
 * A turn's trace under the rule: the messenger mode (no reasoning, no steps,
 * no figures, the dots while it runs), with no live line of its own and no
 * agent messages beside the work. The same props when the rule is off.
 */
export function useFinalOnlyTrace<P extends TraceLookProps>(props: P): P {
  const on = useFinalOnly();
  if (!on) return props;
  return { ...props, messenger: true, companion: false, face: undefined, extras: undefined } as P;
}
