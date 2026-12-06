import { useCallback, useRef, type KeyboardEvent, type RefObject } from "react";
import type { AgentChatStoreHook } from "@/store/agentChat";
import type { ComposerChipFieldHandle } from "@/components/agentchat/ComposerChipField";
import { caretAtEdge, sentMessages, stepHistory, type Browse } from "./inputHistory";

/**
 * Up and Down in the composer walk through the messages already sent in the
 * open chat (hook in components/agentchat/AgentComposer.tsx). Up on the first
 * line shows the previous message, Down on the last line the next one, and
 * Down past the newest gives back the draft that was being typed. Anywhere
 * else the arrows move the caret as they always did, and the menus that
 * already own the arrows (commands, mentions) are asked first by the caller.
 *
 * Nothing is stored and nothing renders: the history is read from the chat's
 * timeline at the key press, and the walk's position lives in a ref.
 */
export function useInputHistory(store: AgentChatStoreHook, fieldRef: RefObject<ComposerChipFieldHandle | null>) {
  const walk = useRef<{ session: string | null; browse: Browse | null }>({ session: null, browse: null });

  const onKeyDown = useCallback(
    (ev: KeyboardEvent<HTMLElement>): boolean => {
      if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return false;
      if (ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey || ev.nativeEvent.isComposing) return false;
      const field = fieldRef.current;
      if (!field) return false;
      const direction = ev.key === "ArrowUp" ? "up" : "down";
      const { text, caret } = field.getDraft();
      if (!caretAtEdge(ev.currentTarget, text, caret, direction)) return false;
      const { activeSessionId, timeline } = store.getState();
      // A walk belongs to the chat it started in.
      if (walk.current.session !== activeSessionId) walk.current = { session: activeSessionId, browse: null };
      const next = stepHistory(walk.current.browse, sentMessages(timeline.items), text, direction);
      if (!next) return false;
      walk.current.browse = next.browse;
      ev.preventDefault();
      field.setText(next.text);
      return true;
    },
    [store, fieldRef],
  );

  return { onKeyDown };
}
