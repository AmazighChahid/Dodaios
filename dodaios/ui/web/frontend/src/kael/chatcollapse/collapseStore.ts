import { create } from "zustand";

/** Where the collapsed/expanded choice for the main conversation is remembered. */
export const CHAT_COLLAPSE_KEY = "kael.home.chatCollapsed.v1";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(CHAT_COLLAPSE_KEY) === "true";
  } catch {
    // Storage blocked: start expanded so the conversation is never lost.
    return false;
  }
}

interface ChatCollapseStore {
  /** The main conversation is folded down to its bar. */
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  toggle: () => void;
}

/**
 * The main conversation, collapsed or expanded. A write that throws only means
 * the choice does not survive a restart.
 */
export const useChatCollapseStore = create<ChatCollapseStore>((set, get) => ({
  collapsed: readCollapsed(),
  setCollapsed: (collapsed) => {
    try {
      window.localStorage.setItem(CHAT_COLLAPSE_KEY, String(collapsed));
    } catch {
      /* storage unavailable */
    }
    set({ collapsed });
  },
  toggle: () => get().setCollapsed(!get().collapsed),
}));
