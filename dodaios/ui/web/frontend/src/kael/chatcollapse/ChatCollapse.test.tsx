import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useI18nStore } from "@/i18n";
import { CHAT_COLLAPSE_KEY, useChatCollapseStore } from "./collapseStore";
import { ChatCollapse } from "./ChatCollapse";

beforeEach(() => {
  localStorage.clear();
  useChatCollapseStore.setState({ collapsed: false });
  useI18nStore.getState().setUi("en", { push: false });
});

afterEach(cleanup);

describe("ChatCollapse", () => {
  it("folds the conversation to a bar and back, keeping the same element mounted", () => {
    render(
      <ChatCollapse enabled>
        <div data-testid="chat" />
      </ChatCollapse>,
    );
    const chat = screen.getByTestId("chat");
    expect(screen.queryByTestId("kael-chat-expand")).toBeNull();

    fireEvent.click(screen.getByTestId("kael-chat-collapse"));
    expect(localStorage.getItem(CHAT_COLLAPSE_KEY)).toBe("true");
    expect(screen.getByTestId("kael-chat-body").dataset.collapsed).toBe("true");
    expect(screen.queryByTestId("kael-chat-collapse")).toBeNull();
    // Still the same node in the page: state, typing and reading position survive.
    expect(screen.getByTestId("chat")).toBe(chat);

    fireEvent.click(screen.getByTestId("kael-chat-expand"));
    expect(localStorage.getItem(CHAT_COLLAPSE_KEY)).toBe("false");
    expect(screen.getByTestId("kael-chat-body").dataset.collapsed).toBe("false");
    expect(screen.queryByTestId("kael-chat-expand")).toBeNull();
    expect(screen.getByTestId("chat")).toBe(chat);
  });

  it("leaves the column as shipped where the conversation is not the assistant's own", () => {
    useChatCollapseStore.setState({ collapsed: true });
    render(
      <ChatCollapse enabled={false}>
        <div data-testid="chat" />
      </ChatCollapse>,
    );
    expect(screen.getByTestId("kael-chat-body").dataset.collapsed).toBe("false");
    expect(screen.queryByTestId("kael-chat-collapse")).toBeNull();
    expect(screen.queryByTestId("kael-chat-expand")).toBeNull();
  });
});
