import { useContext, useMemo, type ReactNode } from "react";

import { ThreadTurn, type Decide } from "@/components/agentic/threads/ThreadTimeline";
import { AnswerCodingAgents } from "@/components/agentchat/AnswerCodingAgents";
import type { TurnItem } from "@/components/agentchat/reduce";
import { formatTokens, outputTokens } from "@/components/agentchat/toolView";
import { useT } from "@/i18n";
import { ThreadLookContext } from "./liveFold";

/**
 * The assistant's conversation reads like a coding thread.
 *
 * The person follows the assistant's work the way a thread of the Agentic IDE
 * shows a coding agent's: no bubbles, the words written across the column
 * and streaming in while they are written, the messages it writes between
 * two steps in place, and its calls and thoughts as quiet grey lines between
 * them. While a turn works its work stays folded behind one closed
 * "Working for 12s" line (kael/threadlook/liveFold.ts) and its last line
 * shows the clock and the tokens so far; once it is over, the same line
 * says "Worked for 1m 30s", closed until a tap opens it, and the answer
 * stays. Each turn is drawn by the very component the threads use
 * (`ThreadTurn`), so the two read and behave the same; its cards (an
 * approval, an open question, a credential) are drawn in the turn, since
 * this chat has no thread composer to answer them in.
 *
 * Hooks (kael/HOOKS.md): `<ThreadLook>` around the assistant's timeline in
 * components/home/ChatStage.tsx; `useThreadLook` and `<ThreadLookTurn>` in
 * `Turn` of components/agentchat/AgentTimeline.tsx. Topic branches merged
 * into the thread (kael/topics) and side threads are drawn by the same
 * timeline, so they follow it too. The Agentic IDE and an agent's chat draw
 * as shipped.
 */
/** Turns the look on for the timelines inside (and their side threads); `on` false leaves any look from above. */
export function ThreadLook({ on, children }: { on: boolean; children: ReactNode }) {
  const above = useContext(ThreadLookContext);
  return <ThreadLookContext.Provider value={on || above}>{children}</ThreadLookContext.Provider>;
}

export function useThreadLook(): boolean {
  return useContext(ThreadLookContext);
}

/** One turn of the assistant's conversation, as a thread draws it. */
export function ThreadLookTurn({ turn, onDecide, extras }: {
  turn: TurnItem;
  onDecide: Decide;
  /** Agent messages that arrived while the turn worked: they fold with its work. */
  extras?: { key: string; node: ReactNode }[];
}) {
  const t = useT();
  const tokens = outputTokens(turn.usage ?? turn.liveUsage);
  // The finished turn's closing line says what it used, beside "Worked for …".
  const receipt = turn.status === "running" || !tokens
    ? undefined
    : <span aria-live="off" className="tabular-nums">{formatTokens(tokens)} {t("agent_chat.tokens")}</span>;
  const texts = useMemo(() => turn.blocks.flatMap((block) => block.kind === "text" ? [block.text] : []), [turn.blocks]);
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="agent-turn" data-look="thread" data-message-id={turn.id} data-status={turn.status}>
      <ThreadTurn turn={turn} prompts="inline" onDecide={onDecide} extras={extras} receipt={receipt} />
      <AnswerCodingAgents threads={turn.codingThreads} texts={texts} />
    </div>
  );
}
