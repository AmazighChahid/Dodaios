import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { OctagonX } from "lucide-react";
import { fill, useT } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * Kill switch of the assistant chat: ends every LLM session Dodaios started
 * (chat turns, missions, Agentic IDE panes, hosted CLIs) through the Kael
 * route. The first click arms it, a second one within a few seconds fires.
 */

const ARM_MS = 4000;

export interface KillAllResponse {
  ok: boolean;
  counts: Record<string, number>;
  errors: Record<string, string>;
}

export async function killAllSessions(): Promise<KillAllResponse> {
  const res = await fetch("/api/missions/kael/kill-all", { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** How many sessions the reply says were ended. */
export function killedCount(reply: KillAllResponse): number {
  return Object.values(reply.counts ?? {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
}

type Phase = "idle" | "armed" | "busy" | "done" | "failed";

export function KillAllButton({ className }: { className?: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("idle");
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (phase !== "armed" && phase !== "done" && phase !== "failed") return;
    const timer = window.setTimeout(() => setPhase("idle"), ARM_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  async function onClick() {
    if (phase === "busy") return;
    if (phase !== "armed") {
      setPhase("armed");
      return;
    }
    setPhase("busy");
    try {
      const reply = await killAllSessions();
      setCount(killedCount(reply));
      setPhase(reply.ok ? "done" : "failed");
    } catch {
      setPhase("failed");
    }
    void queryClient.invalidateQueries({ queryKey: ["kael"] });
  }

  const label =
    phase === "armed"
      ? t("kael.kill_all.confirm")
      : phase === "busy"
        ? t("kael.kill_all.busy")
        : phase === "done"
          ? fill(t("kael.kill_all.done"), { count })
          : phase === "failed"
            ? t("kael.kill_all.failed")
            : "";

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={phase === "busy"}
      data-testid="kael-kill-all"
      title={t("kael.kill_all.hint")}
      aria-label={t("kael.kill_all.hint")}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60",
        phase === "armed" || phase === "failed"
          ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
          : "bg-secondary/70 text-foreground/70 hover:bg-destructive/15 hover:text-destructive",
        className,
      )}
    >
      <OctagonX aria-hidden className="h-4 w-4 shrink-0" />
      {label && <span className="whitespace-nowrap">{label}</span>}
    </button>
  );
}
