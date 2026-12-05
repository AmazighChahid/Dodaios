import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Network, X } from "lucide-react";
import { ChatMarkdown } from "@/components/agentchat/ChatMarkdown";
import { traceDuration } from "@/components/agentchat/traceEntries";
import { SubagentMark } from "@/components/agentic/threads/ThreadSubagents";
import { shortCount } from "@/components/agentic/threads/subagents";
import { fetchMissionDetail, fetchMissionResult } from "@/components/missions/api";
import { fill, useT } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  agentMapNode,
  chatMissionsQueryKey,
  fetchChatMissions,
  missionStatus,
  nodeDurationMs,
  runningCount,
  type AgentMapNode,
} from "./agentMap";

/**
 * The agents a chat delegated, drawn as a map: the chat on the left, one card
 * per delegated agent on the right with its state, time and tokens, and a
 * detail page per agent with its task and result. Fed by the missions API,
 * polled while any agent still works.
 */

const POLL_MS = 3000;

/** The chat's delegated agents; `withDetails` loads each one's workers and usage. */
export function useChatAgents(sessionId: string | null, withDetails: boolean) {
  const list = useQuery({
    queryKey: chatMissionsQueryKey(sessionId),
    queryFn: () => fetchChatMissions(sessionId as string),
    enabled: Boolean(sessionId),
    refetchInterval: (query) =>
      query.state.data?.missions.some((mission) => missionStatus(mission.state) === "running") ? POLL_MS : POLL_MS * 5,
  });
  const missions = useMemo(() => list.data?.missions ?? [], [list.data]);
  const details = useQueries({
    queries: missions.map((mission) => ({
      queryKey: ["missions", "detail", mission.id],
      queryFn: () => fetchMissionDetail(mission.id),
      enabled: withDetails,
      refetchInterval: missionStatus(mission.state) === "running" ? POLL_MS : false,
    })),
  });
  const nodes = missions.map((mission, index) => agentMapNode(mission, details[index]?.data ?? null));
  return { nodes, loading: list.isLoading, error: list.isError };
}

/** Re-renders once a second while something runs, so live durations tick. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** "6m 3s · 222.4k tokens" */
function nodeMeta(node: AgentMapNode, now: number, t: (key: string) => string): string {
  const parts = [traceDuration(nodeDurationMs(node, now))];
  if (node.tokens) parts.push(fill(t("ide_threads.tokens"), { count: shortCount(node.tokens) }));
  return parts.join(" · ");
}

const STATUS_WORD = {
  running: "ide_threads.sub_status_running",
  done: "ide_threads.sub_status_done",
  failed: "ide_threads.sub_status_failed",
  stopped: "ide_threads.sub_status_stopped",
} as const;

function AgentCard({ node, now, onOpen }: { node: AgentMapNode; now: number; onOpen: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="agent-map-card"
      className={cn(
        "flex w-full min-w-0 flex-col gap-0.5 rounded-lg border border-border bg-card px-3 py-2 text-left",
        "transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
      )}
    >
      <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
        <SubagentMark status={node.status} />
        <span className="truncate">{node.title}</span>
      </span>
      <span className="pl-[22px] text-xs tabular-nums text-muted-foreground">{nodeMeta(node, now, t)}</span>
    </button>
  );
}

function AgentTree({ nodes, now, chatTitle, onOpen }: { nodes: AgentMapNode[]; now: number; chatTitle: string; onOpen: (id: string) => void }) {
  const t = useT();
  const busy = runningCount(nodes) > 0;
  return (
    <div className="flex items-center gap-0" data-testid="agent-map-tree">
      <div className="w-[42%] shrink-0 rounded-lg border border-border bg-card px-3 py-2">
        <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
          <span aria-hidden className={cn("h-2.5 w-2.5 shrink-0 rounded-full", busy ? "bg-success" : "bg-muted-foreground/50")} />
          <span className="truncate">{chatTitle || t("kael.agent_map.main_chat")}</span>
        </span>
        <span className="block pl-[18px] text-xs text-muted-foreground">{t("kael.agent_map.main_chat")}</span>
      </div>
      <span aria-hidden className="h-px w-6 shrink-0 bg-border" />
      <ul className="flex min-w-0 flex-1 flex-col gap-2 border-l border-border py-1 pl-0">
        {nodes.map((node) => (
          <li key={node.id} className="flex min-w-0 items-center">
            <span aria-hidden className="h-px w-4 shrink-0 bg-border" />
            <AgentCard node={node} now={now} onOpen={() => onOpen(node.id)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</h3>
      {children}
    </section>
  );
}

function AgentDetail({ node, now, onBack }: { node: AgentMapNode; now: number; onBack: () => void }) {
  const t = useT();
  const ended = node.status !== "running";
  const result = useQuery({
    queryKey: ["missions", "result", node.id],
    queryFn: () => fetchMissionResult(node.id),
    enabled: ended,
  });
  const facts = [t(STATUS_WORD[node.status]), t("kael.agent_map.agent_type"), ...node.models, t("kael.agent_map.background")];
  const summary = result.data?.summary || result.data?.reason || node.failure;
  return (
    <div className="flex min-h-0 flex-col gap-4" data-testid="agent-map-detail">
      <header className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={t("kael.agent_map.back")}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
        </button>
        <SubagentMark status={node.status} />
        <h2 className="truncate text-base font-semibold text-foreground">{node.title}</h2>
      </header>
      <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        <span>{facts.join(" · ")}</span>
        <span>{t("kael.agent_map.spawned_by")}</span>
        <span className="tabular-nums">{nodeMeta(node, now, t)}</span>
        {node.steps > 0 && <span>{fill(t("kael.agent_map.steps"), { steps: node.steps, workers: node.workers })}</span>}
      </div>
      {!ended && node.activity && (
        <Section label={t("kael.agent_map.progress")}>
          <p className="text-sm text-foreground">{node.activity}</p>
        </Section>
      )}
      <Section label={t("kael.agent_map.result")}>
        {ended && summary ? (
          <ChatMarkdown text={summary} className="text-sm text-foreground" />
        ) : (
          <p className="text-sm text-muted-foreground">{t(ended ? "kael.agent_map.no_result" : "kael.agent_map.still_working")}</p>
        )}
      </Section>
      <Section label={t("kael.agent_map.task")}>
        <p className="whitespace-pre-wrap text-sm text-muted-foreground">{node.prompt}</p>
      </Section>
    </div>
  );
}

export function AgentMapDialog({
  open,
  onOpenChange,
  sessionId,
  chatTitle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string | null;
  chatTitle: string;
}) {
  const t = useT();
  const { nodes, loading, error } = useChatAgents(sessionId, open);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const now = useNow(open && runningCount(nodes) > 0);
  const selected = nodes.find((node) => node.id === selectedId) ?? null;

  useEffect(() => {
    if (!open) setSelectedId(null);
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-[#090909]/70 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none" />
        <Dialog.Content
          data-testid="agent-map-dialog"
          className={cn(
            "fixed left-1/2 top-1/2 z-[90] flex max-h-[min(84dvh,44rem)] w-[min(760px,calc(100vw-2rem))]",
            "-translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg",
            "bg-popover shadow-float outline-none",
            "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 motion-reduce:animate-none",
          )}
        >
          <header className="flex items-start justify-between gap-4 px-5 pt-4">
            <div className="min-w-0">
              <Dialog.Title className="font-display text-base font-semibold tracking-tight text-foreground">
                {t("kael.agent_map.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-muted-foreground">
                {fill(t(nodes.length === 1 ? "kael.agent_map.subtitle_one" : "kael.agent_map.subtitle_other"), { count: nodes.length })}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={t("kael.agent_map.close")}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {selected ? (
              <AgentDetail node={selected} now={now} onBack={() => setSelectedId(null)} />
            ) : nodes.length ? (
              <AgentTree nodes={nodes} now={now} chatTitle={chatTitle} onOpen={setSelectedId} />
            ) : (
              <p className="text-sm text-muted-foreground">
                {t(error ? "kael.agent_map.load_failed" : loading ? "kael.agent_map.loading" : "kael.agent_map.empty")}
              </p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The way into the map from a chat: "2 agents", with a spinner while one
 * works. Absent until the chat delegated something.
 */
export function AgentMapButton({ sessionId, chatTitle, className }: { sessionId: string | null; chatTitle: string; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { nodes } = useChatAgents(sessionId, false);
  if (!nodes.length) return null;
  const busy = runningCount(nodes);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="agent-map-button"
        className={cn(
          "flex h-7 items-center gap-1.5 rounded-full border border-border-strong bg-card px-3 text-xs text-muted-foreground shadow-float",
          "transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong",
          className,
        )}
      >
        {busy ? <SubagentMark status="running" className="h-3 w-3" /> : <Network aria-hidden className="h-3 w-3" />}
        <span className="tabular-nums">
          {fill(t(nodes.length === 1 ? "kael.agent_map.button_one" : "kael.agent_map.button_other"), { count: nodes.length })}
        </span>
      </button>
      <AgentMapDialog open={open} onOpenChange={setOpen} sessionId={sessionId} chatTitle={chatTitle} />
    </>
  );
}
