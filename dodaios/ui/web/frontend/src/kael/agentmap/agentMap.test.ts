import { describe, expect, it } from "vitest";
import type { EventEnvelope, MissionDetail, MissionSummary } from "@/types/missions";
import { agentMapNode, missionStatus, missionTitle, nodeDurationMs, runningCount } from "./agentMap";

function summary(overrides: Partial<MissionSummary> = {}): MissionSummary {
  return {
    id: "m1",
    prompt: "Task: Audit the skills folder\nMore context",
    state: "RUNNING",
    language: "en",
    created_ms: 1_000,
    updated_ms: 5_000,
    iteration: 0,
    cost_usd: 0,
    ...overrides,
  };
}

function event(payload: Record<string, unknown>, workerId: string | null = null): EventEnvelope {
  return {
    event_id: crypto.randomUUID(),
    seq: null,
    mission_id: "m1",
    parent_event_id: null,
    worker_id: workerId,
    source_actor: "worker",
    ts_ms: 2_000,
    schema_version: 1,
    payload: payload as unknown as EventEnvelope["payload"],
  };
}

function detail(mission: MissionSummary, events: EventEnvelope[]): MissionDetail {
  return { mission, events, verdicts: [], worker_snapshots: [] };
}

describe("missionStatus", () => {
  it("maps every live state to running and each ending to its outcome", () => {
    expect(missionStatus("CRITIQUING")).toBe("running");
    expect(missionStatus("WAITING_CAPACITY")).toBe("running");
    expect(missionStatus("APPROVED")).toBe("done");
    expect(missionStatus("TIMED_OUT")).toBe("failed");
    expect(missionStatus("CANCELLED")).toBe("stopped");
  });
});

describe("missionTitle", () => {
  it("keeps the first meaningful line without the task prefix", () => {
    expect(missionTitle("Task: Audit the skills folder\nMore")).toBe("Audit the skills folder");
  });

  it("shortens a long line", () => {
    expect(missionTitle("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("agentMapNode", () => {
  it("shows a running mission from its summary alone", () => {
    const node = agentMapNode(summary());
    expect(node).toMatchObject({ title: "Audit the skills folder", status: "running", endedMs: null, tokens: null, workers: 0 });
    expect(nodeDurationMs(node, 4_000)).toBe(3_000);
  });

  it("sums each worker's latest usage while the mission runs", () => {
    const mission = summary();
    const node = agentMapNode(mission, detail(mission, [
      event({ event_type: "MissionPlanReady", plan: [{}, {}], n_workers: 2, expected_output: "" }),
      event({ event_type: "WorkerSpawned", worker_id: "w1", step: {}, pid: 1, cli: "codex", model: "gpt-5.5", worktree: "", session_id: null }, "w1"),
      event({ event_type: "WorkerSpawned", worker_id: "w2", step: {}, pid: 2, cli: "claude", model: "opus", worktree: "", session_id: null }, "w2"),
      event({ event_type: "WorkerProgress", worker_id: "w1", pct: null, note: "reading", stalled: false, tokens_so_far: 1_000, cost_so_far: 0 }, "w1"),
      event({ event_type: "WorkerProgress", worker_id: "w1", pct: null, note: "writing", stalled: false, tokens_so_far: 3_000, cost_so_far: 0 }, "w1"),
      event({ event_type: "WorkerDraftReady", worker_id: "w2", artifact_uri: "", diff: "", tokens_used: 2_000, cost_usd: 0, session_id: "" }, "w2"),
    ]));
    expect(node).toMatchObject({ tokens: 5_000, workers: 2, steps: 2, activity: "writing", models: ["codex gpt-5.5", "claude opus"] });
  });

  it("uses the approved total and the end time once the mission landed", () => {
    const mission = summary({ state: "APPROVED", updated_ms: 9_000 });
    const node = agentMapNode(mission, detail(mission, [
      event({ event_type: "MissionApproved", result_uri: "", tokens_used: 222_400, cost_usd: 0, wall_ms: 8_000, summary_de: "", summary_en: "done" }),
    ]));
    expect(node).toMatchObject({ status: "done", tokens: 222_400, endedMs: 9_000 });
    expect(nodeDurationMs(node, 99_000)).toBe(8_000);
  });

  it("keeps the failure detail", () => {
    const mission = summary({ state: "FAILED" });
    const node = agentMapNode(mission, detail(mission, [
      event({ event_type: "MissionFailed", reason: "worker_timeout", error_class: null, last_state: "RUNNING", partial_artifacts: [], error_detail: "No output for 10 min" }),
    ]));
    expect(node.failure).toBe("No output for 10 min");
  });
});

describe("runningCount", () => {
  it("counts the agents still working", () => {
    const nodes = [agentMapNode(summary()), agentMapNode(summary({ id: "m2", state: "APPROVED" }))];
    expect(runningCount(nodes)).toBe(1);
  });
});
