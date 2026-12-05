/**
 * The agent map's data: the work one chat delegated (coding agents, missions,
 * team agents...), read from the jobs ledger by the Kael route and reduced to
 * what a card and its detail page show.
 */
import type { SubagentStatus } from "@/components/agentchat/reduce";

/** One delegated job as the Kael route returns it. */
export interface ChatAgentJob {
  id: string;
  kind: string;
  title: string;
  state: string;
  status: string;
  progress: string;
  summary: string;
  error: string;
  cost_usd: number | null;
  created_ms: number;
  updated_ms: number;
  /** The agent chat the job started, "" when it has none. */
  thread: string;
  tokens: number | null;
  models: string[];
}

export interface ChatAgentsResponse {
  agents: ChatAgentJob[];
}

/** One delegated agent as the map draws it. */
export interface AgentMapNode {
  id: string;
  kind: string;
  title: string;
  task: string;
  status: SubagentStatus;
  startedMs: number;
  /** Null while the work runs. */
  endedMs: number | null;
  tokens: number | null;
  models: string[];
  /** What the work reports while it runs. */
  activity: string;
  result: string;
  failure: string;
  thread: string;
}

/** Query key of one chat's delegated agents. */
export function chatAgentsQueryKey(sessionId: string | null) {
  return ["kael", "agent-map", sessionId] as const;
}

/** The work a chat delegated, newest first. */
export async function fetchChatAgents(sessionId: string): Promise<ChatAgentsResponse> {
  const res = await fetch(`/api/missions/kael/agents/${encodeURIComponent(sessionId)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const STATUS: Record<string, SubagentStatus> = {
  queued: "running",
  running: "running",
  blocked: "running",
  done: "done",
  failed: "failed",
  interrupted: "stopped",
  cancelled: "stopped",
};

/** Ledger state to the card's mark; an unknown state counts as still working. */
export function jobStatus(state: string): SubagentStatus {
  return STATUS[state] ?? "running";
}

/** The card's title: the delegated task's first line, without its agent prefix, kept short. */
export function jobTitle(title: string, max = 80): string {
  const line = title
    .split(/\r?\n/)
    .map((part) => part.replace(/^[\w .-]{1,24}:\s+/, "").replace(/^(question to answer|task)\s*:\s*/i, "").trim())
    .find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export function agentMapNode(job: ChatAgentJob): AgentMapNode {
  const status = jobStatus(job.state);
  return {
    id: job.id,
    kind: job.kind,
    title: jobTitle(job.title) || job.id,
    task: job.title,
    status,
    startedMs: job.created_ms,
    endedMs: status === "running" ? null : job.updated_ms,
    tokens: job.tokens && job.tokens > 0 ? job.tokens : null,
    models: job.models,
    activity: job.progress || job.status,
    result: job.summary,
    failure: job.error,
    thread: job.thread,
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
