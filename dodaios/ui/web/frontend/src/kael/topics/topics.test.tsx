import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useI18nStore } from "@/i18n";
import { useAgentChatStore } from "@/store/agentChat";
import { OWN_NOTICE_KINDS, groupBackgroundRuns } from "@/components/agentchat/backgroundLine";
import type { NoticeItem } from "@/components/agentchat/reduce";
import { TopicsBar } from "./TopicsBar";
import { TopicNotice, isTopicNotice } from "./TopicNotice";
import { TOPIC_MESSAGE_NOTICE, TOPIC_QUESTION_NOTICE, useTopicsStore, type TopicsOverview } from "./topicsStore";

const OVERVIEW: TopicsOverview = {
  session_id: "main",
  topics: [
    { topic_id: "t1", session_id: "b1", title: "Kitchen quote", state: "running", last_line: "Calling two builders", last_from: "assistant", updated_ms: 3, created_ms: 1 },
    { topic_id: "t2", session_id: "b2", title: "Taxes", state: "waiting", last_line: "Which year do you need?", last_from: "assistant", updated_ms: 2, created_ms: 1 },
    { topic_id: "t3", session_id: "b3", title: "Lisbon trip", state: "done", last_line: "", last_from: "", updated_ms: 1, created_ms: 1 },
  ],
  messages: { m1: { topic_id: "t1", title: "Kitchen quote", moved: false } },
};

let openSession: ReturnType<typeof vi.fn<(sessionId: string) => void>>;
let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
}

beforeEach(() => {
  localStorage.clear();
  useI18nStore.getState().setUi("en", { push: false });
  openSession = vi.fn<(sessionId: string) => void>();
  useAgentChatStore.setState({ openSession, activeSessionId: "main" });
  useTopicsStore.setState({ overview: OVERVIEW, loading: false });
  fetchMock = vi.fn((url: string) => json(String(url).includes("/move") ? { topic_id: "t2", title: "Taxes" } : OVERVIEW));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TopicsBar", () => {
  it("shows one card per topic with its state and last line, and opens a branch in one tap", () => {
    render(<TopicsBar enabled />);
    const cards = screen.getAllByTestId("kael-topic-card");
    expect(cards.map((card) => within(card).getByText(/Kitchen quote|Taxes|Lisbon trip/).textContent)).toEqual(["Kitchen quote", "Taxes", "Lisbon trip"]);
    expect(cards.map((card) => card.querySelector("[data-state]")?.getAttribute("data-state"))).toEqual(["running", "waiting", "done"]);
    expect(within(cards[0]).getByText("Running")).toBeTruthy();
    expect(within(cards[1]).getByText("Waiting for you")).toBeTruthy();
    expect(within(cards[1]).getByText("Which year do you need?")).toBeTruthy();
    expect(within(cards[2]).getByText("No answer yet")).toBeTruthy();
    expect(screen.getByTestId("kael-topics-toggle").textContent).toContain("3 topics");

    fireEvent.click(cards[1]);
    expect(openSession).toHaveBeenCalledWith("b2");
  });

  it("folds the cards to one row and remembers it", () => {
    render(<TopicsBar enabled />);
    fireEvent.click(screen.getByTestId("kael-topics-toggle"));
    expect(screen.queryAllByTestId("kael-topic-card")).toHaveLength(0);
    expect(localStorage.getItem("kael.topics.folded.v1")).toBe("true");
  });

  it("inside a branch shows its title and state, and returns to the main conversation in one tap", () => {
    useAgentChatStore.setState({ activeSessionId: "b2" });
    render(<TopicsBar enabled />);
    expect(screen.queryByTestId("kael-topics")).toBeNull();
    const header = screen.getByTestId("kael-branch-header");
    expect(within(header).getByText("Taxes")).toBeTruthy();
    expect(within(header).getByText("Waiting for you")).toBeTruthy();
    fireEvent.click(screen.getByTestId("kael-branch-back"));
    expect(openSession).toHaveBeenCalledWith("main");
  });

  it("draws nothing in another chat, or where the conversation is not the assistant's own", () => {
    useAgentChatStore.setState({ activeSessionId: "someone-else" });
    const { container, rerender } = render(<TopicsBar enabled />);
    expect(container.textContent).toBe("");
    useAgentChatStore.setState({ activeSessionId: "main" });
    rerender(<TopicsBar enabled={false} />);
    expect(container.textContent).toBe("");
  });

  it("reads the topics again from the Kael route", async () => {
    render(<TopicsBar enabled />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/agent-chat/kael/topics"));
  });
});

function routed(overrides: Partial<NoticeItem> = {}): NoticeItem {
  return {
    type: "notice", id: "n-1", kind: TOPIC_MESSAGE_NOTICE, text: "Get me a kitchen quote", agentName: "", agentId: "",
    status: "", tsMs: 1, resolved: "",
    data: { kind: TOPIC_MESSAGE_NOTICE, message_id: "m1", topic_id: "t1", title: "Kitchen quote", branch_session: "b1" },
    ...overrides,
  };
}

describe("TopicNotice", () => {
  it("shows the person's message with the label of its branch, never folded into a background line", () => {
    const item = routed();
    expect(isTopicNotice(item)).toBe(true);
    expect(OWN_NOTICE_KINDS.has(TOPIC_MESSAGE_NOTICE)).toBe(true);
    expect(groupBackgroundRuns([item])).toEqual([item]);
    render(<TopicNotice item={item} />);
    expect(screen.getByText("Get me a kitchen quote")).toBeTruthy();
    expect(screen.getByTestId("kael-topic-label").textContent).toBe("Kitchen quote");
  });

  it("moves the message to another branch from its label", async () => {
    render(<TopicNotice item={routed()} />);
    fireEvent.click(screen.getByTestId("kael-topic-label"));
    const targets = screen.getAllByTestId("kael-topic-move-to");
    expect(targets.map((button) => button.textContent)).toEqual(["Taxes", "Lisbon trip"]);
    fireEvent.click(targets[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent-chat/kael/topics/messages/m1/move",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ topic_id: "t2" }) }),
    ));
    await waitFor(() => expect(screen.queryByTestId("kael-topic-move")).toBeNull());
  });

  it("moves the message to a new branch it names", async () => {
    render(<TopicNotice item={routed()} />);
    fireEvent.click(screen.getByTestId("kael-topic-label"));
    fireEvent.click(screen.getByTestId("kael-topic-new"));
    fireEvent.change(screen.getByTestId("kael-topic-new-title"), { target: { value: "Garden" } });
    fireEvent.click(screen.getByTestId("kael-topic-new-create"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent-chat/kael/topics/messages/m1/move",
      expect.objectContaining({ body: JSON.stringify({ title: "Garden" }) }),
    ));
  });

  it("follows a move: the label reads the branch the message is in now", () => {
    useTopicsStore.setState({ overview: { ...OVERVIEW, messages: { m1: { topic_id: "t2", title: "Taxes", moved: true } } } });
    render(<TopicNotice item={routed()} />);
    expect(screen.getByTestId("kael-topic-label").textContent).toBe("Taxes");
    fireEvent.click(screen.getByTestId("kael-topic-label"));
    fireEvent.click(screen.getByTestId("kael-topic-open"));
    expect(openSession).toHaveBeenCalledWith("b2");
  });
});

function question(): NoticeItem {
  return {
    type: "notice", id: "n-2", kind: TOPIC_QUESTION_NOTICE, text: "Add a destruction animation", agentName: "", agentId: "",
    status: "", tsMs: 2, resolved: "",
    data: {
      kind: TOPIC_QUESTION_NOTICE, question_id: "q1", message_id: "q1", topic_id: "t1", title: "Kitchen quote",
      branch_session: "b1", new_title: "Destruction animation", wait_s: 600,
    },
  };
}

describe("Topic question", () => {
  it("asks topic X or a new subject, answers in one tap, then shows the label of where it went", async () => {
    const item = question();
    expect(isTopicNotice(item)).toBe(true);
    expect(OWN_NOTICE_KINDS.has(TOPIC_QUESTION_NOTICE)).toBe(true);
    const { rerender } = render(<TopicNotice item={item} />);
    expect(screen.getByText("Add a destruction animation")).toBeTruthy();
    expect(screen.getByText("Is this about “Kitchen quote” or a new subject?")).toBeTruthy();
    expect(screen.getByText("Without an answer, it goes to “Kitchen quote” in 10 min.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("kael-topic-answer-topic"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent-chat/kael/topics/questions/q1/answer",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ choice: "topic" }) }),
    ));
    useTopicsStore.setState({ overview: { ...OVERVIEW, messages: { q1: { topic_id: "t1", title: "Kitchen quote", moved: false } } } });
    rerender(<TopicNotice item={item} />);
    expect(screen.queryByTestId("kael-topic-question")).toBeNull();
    expect(screen.getByTestId("kael-topic-label").textContent).toBe("Kitchen quote");
  });

  it("sends the message to a new subject when the person says so", async () => {
    render(<TopicNotice item={question()} />);
    fireEvent.click(screen.getByTestId("kael-topic-answer-new"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent-chat/kael/topics/questions/q1/answer",
      expect.objectContaining({ body: JSON.stringify({ choice: "new" }) }),
    ));
  });
});
