import { useEffect } from "react";
import { useHomeStore } from "@/store/home";

/** The query parameter that names the agent whose chat a link opens (`?view=chats&agent=<id>`). */
export const AGENT_PARAM = "agent";

/**
 * Opens the chat a link points at (hook in App.tsx, beside the section memory).
 *
 * The ntfy note of a finished chat carries `/?view=chats&agent=<id>` for an
 * agent's chat; `view` is read by the shell as for any reload, and this opens
 * that agent's chat on the front page. A link with no `agent` opens the
 * assistant's own conversation. The parameter is dropped from the address once
 * used, so a reload does not reopen it over a chat the person has moved on from.
 */
export function useChatDeepLink(): void {
  useEffect(() => {
    const url = new URL(window.location.href);
    const agent = url.searchParams.get(AGENT_PARAM)?.trim();
    if (!agent) return;
    useHomeStore.getState().openAgentChat(agent);
    url.searchParams.delete(AGENT_PARAM);
    try {
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      /* a reload would reopen it once more: harmless */
    }
  }, []);
}
