import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useI18nStore } from "@/i18n";
import { AgentMapButton } from "./AgentMapDialog";

const MISSIONS = [
  { id: "m1", prompt: "Task: Audit the skills", state: "APPROVED", language: "en", created_ms: 1_000, updated_ms: 61_000, iteration: 0, cost_usd: 0 },
  { id: "m2", prompt: "Budget the listing", state: "RUNNING", language: "en", created_ms: 2_000, updated_ms: 2_000, iteration: 0, cost_usd: 0 },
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
    const url = String(input);
    if (url === "/api/missions/kael/chat/chat-1") return json({ missions: MISSIONS, total: 2 });
    if (url === "/api/missions/m1/result") return json({ mission_id: "m1", summary: "All **12** skills audited.", reason: null, artifacts: [] });
    const id = url.split("/").pop() as string;
    const mission = MISSIONS.find((item) => item.id === id);
    if (mission) {
      return json({
        mission,
        events: id === "m1"
          ? [{ event_id: "e1", seq: 1, mission_id: "m1", parent_event_id: null, worker_id: null, source_actor: "kontrollierer", ts_ms: 2, schema_version: 1, payload: { event_type: "MissionApproved", result_uri: "", tokens_used: 222_400, cost_usd: 0, wall_ms: 60_000, summary_de: "", summary_en: "" } }]
          : [],
        verdicts: [],
        worker_snapshots: [],
      });
    }
    return new Response("not found", { status: 404 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AgentMapButton", () => {
  it("stays hidden for a chat that delegated nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ missions: [], total: 0 })));
    renderButton();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId("agent-map-button")).toBeNull();
  });

  it("opens the map, then an agent's detail with its result", async () => {
    renderButton();
    fireEvent.click(await screen.findByText("2 agents"));

    expect(await screen.findByText("Agent map")).toBeTruthy();
    expect(screen.getByText("Skills diagnosis")).toBeTruthy();
    expect(await screen.findByText(/1m 00s · 222k tokens/)).toBeTruthy();
    const cards = screen.getAllByTestId("agent-map-card");
    expect(cards).toHaveLength(2);

    fireEvent.click(cards[0]);
    expect(await screen.findByTestId("agent-map-detail")).toBeTruthy();
    expect(screen.getByText("Spawned by the main chat")).toBeTruthy();
    expect(await screen.findByText(/skills audited/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Back to the map"));
    expect(await screen.findByTestId("agent-map-tree")).toBeTruthy();
  });
});
