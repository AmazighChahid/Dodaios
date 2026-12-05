import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useHomeStore } from "@/store/home";
import { useChatDeepLink } from "./useChatDeepLink";

beforeEach(() => {
  useHomeStore.setState({ agentChatId: null });
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("useChatDeepLink", () => {
  it("opens the agent's chat named in the address and drops the parameter", () => {
    window.history.replaceState(null, "", "/?view=chats&agent=researcher");
    renderHook(() => useChatDeepLink());
    expect(useHomeStore.getState().agentChatId).toBe("researcher");
    expect(window.location.search).toBe("?view=chats");
  });

  it("leaves the assistant's own conversation alone when no agent is named", () => {
    window.history.replaceState(null, "", "/?view=chats");
    renderHook(() => useChatDeepLink());
    expect(useHomeStore.getState().agentChatId).toBeNull();
    expect(window.location.search).toBe("?view=chats");
  });
});
