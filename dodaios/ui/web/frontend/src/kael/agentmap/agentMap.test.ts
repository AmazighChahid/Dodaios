import { describe, expect, it } from "vitest";
import { agentMapNode, jobStatus, jobTitle, nodeDurationMs, runningCount, type ChatAgentJob } from "./agentMap";

function job(overrides: Partial<ChatAgentJob> = {}): ChatAgentJob {
  return {
    id: "job_1",
    kind: "ide_submission",
    title: "Claude Code: Question to answer: how solid is the product today",
    state: "running",
    status: "",
    progress: "",
    summary: "",
    error: "",
    cost_usd: null,
    created_ms: 1_000,
    updated_ms: 5_000,
    thread: "t1",
    tokens: null,
    models: ["claude-cli opus"],
    ...overrides,
  };
}

describe("jobStatus", () => {
  it("maps open states to running and each ending to its outcome", () => {
    expect(jobStatus("queued")).toBe("running");
    expect(jobStatus("blocked")).toBe("running");
    expect(jobStatus("done")).toBe("done");
    expect(jobStatus("failed")).toBe("failed");
    expect(jobStatus("interrupted")).toBe("stopped");
    expect(jobStatus("cancelled")).toBe("stopped");
    expect(jobStatus("something new")).toBe("running");
  });
});

describe("jobTitle", () => {
  it("drops the agent and question prefixes", () => {
    expect(jobTitle("Claude Code: Question to answer: how solid is it")).toBe("how solid is it");
    expect(jobTitle("Audit the skills folder")).toBe("Audit the skills folder");
  });

  it("shortens a long line", () => {
    expect(jobTitle("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("agentMapNode", () => {
  it("shows running work with its live duration and progress", () => {
    const node = agentMapNode(job({ progress: "reading the tests" }));
    expect(node).toMatchObject({ title: "how solid is the product today", status: "running", endedMs: null, activity: "reading the tests", thread: "t1" });
    expect(nodeDurationMs(node, 4_000)).toBe(3_000);
  });

  it("keeps the end time, tokens and result once done", () => {
    const node = agentMapNode(job({ state: "done", updated_ms: 9_000, tokens: 222_400, summary: "Score 72/100" }));
    expect(node).toMatchObject({ status: "done", endedMs: 9_000, tokens: 222_400, result: "Score 72/100" });
    expect(nodeDurationMs(node, 99_000)).toBe(8_000);
  });

  it("keeps the failure", () => {
    expect(agentMapNode(job({ state: "failed", error: "No output for 10 min" })).failure).toBe("No output for 10 min");
  });
});

describe("runningCount", () => {
  it("counts the agents still working", () => {
    expect(runningCount([agentMapNode(job()), agentMapNode(job({ id: "job_2", state: "done" }))])).toBe(1);
  });
});
