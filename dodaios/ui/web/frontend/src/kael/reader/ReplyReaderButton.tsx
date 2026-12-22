import { useCallback, useContext, useEffect } from "react";
import { Loader2, Square, Volume2 } from "lucide-react";

import type { TurnItem } from "@/components/agentchat/reduce";
import { ThreadLookContext } from "@/kael/threadlook/liveFold";
import { useT } from "@/i18n";
import { useKaelT } from "@/kael/french/useKaelT";
import { cn } from "@/lib/utils";
import { finalReply } from "./replyText";
import { isReading, startReading, stopReading, useReading } from "./replyReader";

/**
 * Starts or stops GPT-Live's reading of this turn's reply, in the assistant's
 * conversation; `null` in any other thread, which keeps the shipped
 * read-aloud. The reply's text is worked out at the tap, not at each render.
 */
export function useReplyReader(turn: TurnItem): (() => void) | null {
  const on = useContext(ThreadLookContext);
  const t = useT();
  const toggle = useCallback(() => {
    if (isReading(turn.id)) stopReading();
    else startReading(turn.id, finalReply(turn, t, t("trace_report.locale")));
  }, [turn, t]);
  return on ? toggle : null;
}

/**
 * "Read aloud" beside a reply's copy button. The icon is as small as its
 * neighbour's; the area that takes the finger is 44 px and more, out over the
 * empty space around it. While it works it says so in words, and a failure is
 * a sentence beside it: a phone has no tooltip.
 */
export function ReplyReaderButton({ id, onToggle }: { id: string; onToggle: () => void }) {
  const t = useKaelT();
  const { phase, error } = useReading(id);
  // A reply that leaves the screen takes its stop button with it.
  useEffect(() => () => { if (isReading(id)) stopReading(); }, [id]);
  const active = phase === "loading" || phase === "reading";
  const label = t(active ? "kael.reader.stop" : "kael.reader.read");
  return <>
    <button type="button" aria-label={label} title={label} aria-pressed={active} data-testid="kael-read-aloud" data-phase={phase ?? "idle"}
      onClick={onToggle}
      className={cn("relative inline-flex shrink-0 touch-manipulation items-center gap-1.5 rounded p-1 after:absolute after:-inset-y-3 after:-left-1 after:-right-5 after:content-[''] hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "text-foreground" : "text-muted-foreground")}>
      {phase === "loading" ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
        : phase === "reading" ? <Square aria-hidden className="h-3 w-3 fill-current" />
          : <Volume2 aria-hidden className="h-3.5 w-3.5" />}
      {active && <span aria-live="polite">{t(phase === "loading" ? "kael.reader.loading" : "kael.reader.reading")}</span>}
    </button>
    {phase === "error" && error && <span role="alert" className="min-w-0 pl-4 text-destructive">{t(`kael.reader.error.${error}`)}</span>}
  </>;
}
