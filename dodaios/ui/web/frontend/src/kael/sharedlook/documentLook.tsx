import { createContext, useContext, type ReactNode } from "react";
import { CircleDashed } from "lucide-react";

import { TypingBubble } from "@/components/agentchat/TypingBubble";
import { useT } from "@/i18n";
import { useFinalOnly } from "@/kael/finalonly/finalOnly";

/**
 * One chat look for everyone.
 *
 * Upstream draws the assistant's own conversation in a messenger look (grey
 * bubbles on the left, the person's bubble on the right) and every agent's
 * chat in the document look of components/agentchat/AgentTimeline.tsx: the
 * assistant's words written straight across the column, the person's message
 * in its own bubble. Here the assistant's conversation uses the document look
 * too (hook in components/home/ChatStage.tsx), so there is a single way a
 * reply is drawn.
 *
 * A few pieces only the assistant's conversation shows (a side thread's
 * answer, a message it sends on its own, a reminder that came due, a topic's
 * routed message) were written for the messenger look only. The timeline
 * says which look it draws through this context (hook in AgentTimeline), and
 * those pieces follow it through their hooks: the reply as the document
 * look's prose, no face lane, the person's message in the document look's
 * bubble, and the timeline's "Working" line in place of the typing dots.
 */
const DocumentLookContext = createContext(false);

export function DocumentLook({ on, children }: { on: boolean; children: ReactNode }) {
  return <DocumentLookContext.Provider value={on}>{children}</DocumentLookContext.Provider>;
}

/** The timeline around draws the document look (not the messenger look). */
export function useDocumentLook(): boolean {
  return useContext(DocumentLookContext);
}

/**
 * The person's own message bubble in the look of the timeline around:
 * `messenger` in the messenger look, else the bubble AgentTimeline draws for
 * a user item.
 */
export function useOwnBubble(messenger: string): string {
  return useDocumentLook() ? DOCUMENT_OWN_BUBBLE : messenger;
}

/** AgentTimeline's user bubble outside the conversation look (a literal string, for Tailwind). */
export const DOCUMENT_OWN_BUBBLE = "jarvis-user-bubble max-w-[85%] rounded-lg px-4 py-3";

/**
 * The wrapper of an assistant message written for the messenger look: there a
 * two-lane grid (the face lane, then the messages); in the document look one
 * column, the message starting where every reply starts.
 */
export function useLeadTurnClass(): string {
  return useDocumentLook() ? "flex min-w-0 flex-col" : "lead-turn";
}

/**
 * The assistant is on it and nothing of its answer is drawn yet: the same
 * state line a running turn shows under its work, so the line that replaces
 * it moves nothing. `face` is the assistant's pet at work, where the chat
 * shows one; otherwise the turning circle of a working trace. Under the
 * final-answers rule (kael/finalonly) the assistant at work is the typing
 * dots only, the same as a running turn there: no "Working" line, no pet.
 */
export function WorkingLine({ face }: { face?: ReactNode }) {
  const t = useT();
  const finalOnly = useFinalOnly();
  if (finalOnly) {
    return (
      <div className="lead-typing-row" data-testid="agent-working" data-trace-status="working">
        <TypingBubble />
        <span role="status" className="sr-only">{t("work_trace.working")}</span>
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite" data-testid="agent-working" data-trace-status="working"
      className="flex min-w-0 items-center gap-x-2 py-1 text-xs leading-6 text-muted-foreground">
      {face
        ? <span aria-hidden className="inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden">{face}</span>
        : <CircleDashed aria-hidden className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" />}
      <span>{t("work_trace.working")}</span>
    </div>
  );
}
