import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useI18nStore } from "@/i18n";
import { AgentMapButton } from "./AgentMapDialog";

const AGENTS = [
  { id: "job_1", kind: "ide_submission", title: "Claude Code: Audit the skills", state: "done", status: "", progress: "", summary: "All **12** skills audited.", error: "", cost_usd: null, created_ms: 1_000, updated_ms: 61_000, thread: "thread-1", tokens: 222_400, models: ["claude-cli opus"] },
  { id: "job_2", kind: "mission", title: "Budget the listing", state: "running", status: "", progress: "", summary: "", error: "", cost_usd: null, created_ms: 2_000, updated_ms: 2_000, thread: "", tokens: null, models: [] },
];

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function renderButton() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AgentMapButton sessionId="chat-1" chatTitle="Skills diagnosis" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useI18nStore.getState().setUi("en", { push: false });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/missions/kael/agents/chat-1") return json({ agents: AGENTS });
    return new Response("not found", { status: 404 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AgentMapButton", () => {
  it("stays hidden for a chat that delegated nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ agents: [] })));
    renderButton();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId("agent-map-button")).toBeNull();
  });

  it("opens the map, then an agent's detail with its result", async () => {
    renderButton();
    fireEvent.click(await screen.findByText("1 agent")); // the running one; the map lists both

    expect(await screen.findByText("Agent map")).toBeTruthy();
    expect(screen.getByText("Skills diagnosis")).toBeTruthy();
    expect(await screen.findByText(/1m 00s · 222k tokens/)).toBeTruthy();
    const cards = screen.getAllByTestId("agent-map-card");
    expect(cards).toHaveLength(2);

    fireEvent.click(cards[0]);
    expect(await screen.findByTestId("agent-map-detail")).toBeTruthy();
    expect(screen.getByText("Spawned by the main chat")).toBeTruthy();
    expect(screen.getByText(/Coding agent · claude-cli opus/)).toBeTruthy();
    expect(screen.getByText(/skills audited/)).toBeTruthy();
    expect(screen.getByTestId("agent-map-open-thread")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Back to the map"));
    expect(await screen.findByTestId("agent-map-tree")).toBeTruthy();
  });
});
