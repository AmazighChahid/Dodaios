/**
 * The agent map's data: the missions one chat delegated, each reduced to what
 * a card and its detail page show (state, time, tokens, models, result).
 */
import type { SubagentStatus } from "@/components/agentchat/reduce";
import type {
  EventEnvelope,
  MissionApproved,
  MissionDetail,
  MissionFailed,
  MissionPlanReady,
  MissionState,
  MissionSummary,
  WorkerDraftReady,
  WorkerProgress,
  WorkerSpawned,
} from "@/types/missions";

/** One delegated agent as the map draws it. */
export interface AgentMapNode {
  id: string;
  title: string;
  prompt: string;
  status: SubagentStatus;
  state: MissionState;
  startedMs: number;
  /** Null while the mission runs. */
  endedMs: number | null;
  /** Null until a worker reported its usage. */
  tokens: number | null;
  /** "codex gpt-5.5", one per distinct worker CLI and model. */
  models: string[];
  workers: number;
  steps: number;
  /** The latest progress note a worker sent. */
  activity: string;
  /** Why it failed, when it did. */
  failure: string;
}

export interface ChatMissionsResponse {
  missions: MissionSummary[];
  total: number;
}

/** Query key of one chat's missions. */
export function chatMissionsQueryKey(sessionId: string | null) {
  return ["missions", "chat", sessionId] as const;
}

/** The missions a chat delegated, newest first. */
export async function fetchChatMissions(sessionId: string): Promise<ChatMissionsResponse> {
  const res = await fetch(`/api/missions/kael/chat/${encodeURIComponent(sessionId)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const STATUS: Record<MissionState, SubagentStatus> = {
  PENDING: "running",
  RUNNING: "running",
  CRITIQUING: "running",
  LOOPING: "running",
  WAITING_CAPACITY: "running",
  APPROVED: "done",
  FAILED: "failed",
  TIMED_OUT: "failed",
  CANCELLED: "stopped",
};

export function missionStatus(state: MissionState): SubagentStatus {
  return STATUS[state] ?? "running";
}

/** The first meaningful line of a mission prompt, kept short for a card. */
export function missionTitle(prompt: string, max = 80): string {
  const line = prompt
    .split(/\r?\n/)
    .map((part) => part.replace(/^(task|aufgabe)\s*:\s*/i, "").replace(/^[#>*\-\s]+/, "").trim())
    .find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function payloads<T extends EventEnvelope["payload"]>(events: EventEnvelope[], type: T["event_type"]): T[] {
  return events.filter((event) => event.payload.event_type === type).map((event) => event.payload as T);
}

/** Tokens spent: the approved total, else each worker's latest report summed. */
function spentTokens(events: EventEnvelope[]): number | null {
  const approved = payloads<MissionApproved>(events, "MissionApproved").at(-1);
  if (approved && approved.tokens_used > 0) return approved.tokens_used;
  const perWorker = new Map<string, number>();
  for (const progress of payloads<WorkerProgress>(events, "WorkerProgress")) {
    perWorker.set(progress.worker_id, Math.max(perWorker.get(progress.worker_id) ?? 0, progress.tokens_so_far));
  }
  for (const draft of payloads<WorkerDraftReady>(events, "WorkerDraftReady")) {
    perWorker.set(draft.worker_id, Math.max(perWorker.get(draft.worker_id) ?? 0, draft.tokens_used));
  }
  const total = [...perWorker.values()].reduce((sum, value) => sum + value, 0);
  return total > 0 ? total : null;
}

/** A mission as the map shows it; `detail` adds workers, tokens and progress once loaded. */
export function agentMapNode(summary: MissionSummary, detail?: MissionDetail | null): AgentMapNode {
  const mission = detail?.mission ?? summary;
  const events = detail?.events ?? [];
  const status = missionStatus(mission.state);
  const spawned = payloads<WorkerSpawned>(events, "WorkerSpawned");
  const plan = payloads<MissionPlanReady>(events, "MissionPlanReady").at(-1);
  const failed = payloads<MissionFailed>(events, "MissionFailed").at(-1);
  const notes = payloads<WorkerProgress>(events, "WorkerProgress").map((progress) => progress.note ?? "").filter(Boolean);
  return {
    id: mission.id,
    title: missionTitle(mission.prompt) || mission.id.slice(0, 8),
    prompt: mission.prompt,
    status,
    state: mission.state,
    startedMs: mission.created_ms,
    endedMs: status === "running" ? null : (mission.updated_ms ?? summary.updated_ms ?? null),
    tokens: spentTokens(events),
    models: [...new Set(spawned.map((worker) => [worker.cli, worker.model].filter(Boolean).join(" ")))],
    workers: new Set(spawned.map((worker) => worker.worker_id)).size,
    steps: plan ? plan.plan.length || plan.n_workers : 0,
    activity: notes.at(-1) ?? "",
    failure: failed ? (failed.error_detail || failed.reason) : "",
  };
}

/** Elapsed time of a node at `now`, or its full run once ended. */
export function nodeDurationMs(node: AgentMapNode, now: number): number {
  return Math.max(0, (node.endedMs ?? now) - node.startedMs);
}

/** How many delegated agents are still working. */
export function runningCount(nodes: AgentMapNode[]): number {
  return nodes.filter((node) => node.status === "running").length;
}
