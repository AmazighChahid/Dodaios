import { useEffect, useRef } from "react";
import { Loader2, Mic, PhoneOff, RotateCcw, Volume2 } from "lucide-react";

import type { NoticeItem } from "@/components/agentchat/reduce";
import { fill } from "@/i18n";
import { readVoiceInputLevel } from "@/lib/voiceInputLevel";
import { voiceOutputLevelRef } from "@/lib/voiceOutputLevel";
import { cn } from "@/lib/utils";
import { useEventStore } from "@/store/events";
import { useCallStore } from "./call";
import type { Thread } from "./cardsStore";
import { Asked, Clock } from "./KaelCard";
import type { Request, Work } from "./replies";

type Sign = "waiting" | "listening" | "speaking" | "working";

/** Who is heard now: the ring follows the microphone, or the assistant's voice. */
function CallSign({ sign, small }: { sign: Sign; small: boolean }) {
  const ring = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const read = () => (sign === "listening" ? readVoiceInputLevel() : sign === "speaking" ? voiceOutputLevelRef.current ?? 0 : 0);
    const timer = window.setInterval(() => ring.current?.style.setProperty("--level", String(read())), 90);
    return () => window.clearInterval(timer);
  }, [sign]);
  const Icon = sign === "listening" ? Mic : sign === "speaking" ? Volume2 : Loader2;
  return (
    <span aria-hidden className={cn("relative flex items-center justify-center", small ? "h-20 w-20" : "h-36 w-36")}>
      <span ref={ring} className={cn("kael-call-ring absolute inset-0 rounded-full", sign === "listening" ? "bg-accent/25" : "bg-secondary")} />
      <Icon className={cn("relative", small ? "h-9 w-9" : "h-14 w-14", sign === "listening" && "text-accent",
        (sign === "waiting" || sign === "working") && "animate-spin motion-reduce:animate-none")} />
    </span>
  );
}

/**
 * The conversation, in the place of the cards: who listens, speaks or works,
 * what is under way, what waits for the person, and one button to hang up.
 * What is said is not written here; the messages are in the chat.
 */
export function CallCard({ t, work, requests, topicQuestions, onDecide, onRetry, onLeave }: {
  t: (key: string) => string;
  work: Work[];
  requests: Request[];
  topicQuestions: NoticeItem[];
  onDecide: Thread["onDecide"];
  onRetry: () => void;
  onLeave: () => void;
}) {
  const { phase, error, asking, heard, topic } = useCallStore();
  const voice = useEventStore((s) => s.voiceState);
  const failed = phase === "failed";
  const asked = requests.length + topicQuestions.length > 0;
  const crowded = asked || work.length > 0;

  let sign: Sign = "waiting";
  let status = asking ? "kael.cards.mic_asking" : heard ? "kael.cards.call.ready" : "kael.cards.call.opening";
  if (phase === "live") {
    if (voice === "speaking") { sign = "speaking"; status = "kael.cards.call.speaking"; }
    else if (voice === "thinking") { sign = "working"; status = "kael.cards.working"; }
    else if (voice === "listening") { sign = "listening"; status = "kael.cards.mic_open"; }
    else status = voice === "paused" ? "kael.cards.call.paused" : "kael.cards.call.reconnecting";
  }

  return (
    <section data-testid="kael-cards-call" data-phase={phase} data-sign={sign}
      className="absolute inset-0 flex flex-col overflow-hidden rounded-[28px] border border-border bg-card text-foreground shadow-float">
      <div className={cn("flex flex-col items-center justify-center gap-5 px-6 text-center", crowded ? "shrink-0 pb-4 pt-6" : "min-h-0 flex-1")}>
        {failed
          ? <p role="alert" data-testid="kael-cards-call-error" className="max-w-sm text-xl leading-8">{t(`kael.cards.call.error.${error ?? "unavailable"}`)}</p>
          : <>
            <CallSign sign={sign} small={crowded} />
            <p role="status" className="text-2xl font-medium leading-8">{t(status)}</p>
          </>}
        {topic && !failed && <p className="max-w-full truncate text-base text-muted-foreground">{fill(t("kael.cards.call.topic"), { title: topic })}</p>}
      </div>

      {crowded && (
        <div className="scrollbar-jarvis min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2">
          {asked && <Asked t={t} requests={requests} topicQuestions={topicQuestions} onDecide={onDecide} />}
          {work.length > 0 && (
            <div data-testid="kael-cards-call-work" className="mb-6 flex flex-col gap-3">
              <p className="text-base text-muted-foreground">{t("kael.cards.call.work")}</p>
              <ul className="flex flex-col gap-3">
                {work.map(({ id, text, sinceMs }) => (
                  <li key={id} className="flex items-start gap-3 rounded-2xl border border-border p-4 text-base leading-6">
                    <Loader2 aria-hidden className="mt-1 h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
                    <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{text || t("kael.cards.call.work_own")}</span>
                    <span className="shrink-0 text-muted-foreground"><Clock since={sinceMs} /></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="flex shrink-0 flex-col gap-3 px-5 pb-5 pt-3">
        {failed ? (<>
          <button type="button" onClick={onRetry} data-testid="kael-cards-call-retry"
            className="flex h-16 w-full touch-manipulation items-center justify-center gap-3 rounded-full bg-foreground px-4 text-lg font-medium text-background active:opacity-85">
            <RotateCcw aria-hidden className="h-6 w-6" />
            {t("kael.cards.retry")}
          </button>
          <button type="button" onClick={onLeave} data-testid="kael-cards-call-back"
            className="flex h-16 w-full touch-manipulation items-center justify-center rounded-full border border-border bg-background px-4 text-lg font-medium active:bg-secondary">
            {t("kael.cards.call.back")}
          </button>
        </>) : (
          <button type="button" onClick={onLeave} data-testid="kael-cards-hang-up"
            className="flex h-20 w-full touch-manipulation items-center justify-center gap-3 rounded-full bg-destructive px-4 text-xl font-semibold text-destructive-foreground active:opacity-85">
            <PhoneOff aria-hidden className="h-7 w-7" />
            {t("kael.cards.call.hang_up")}
          </button>
        )}
      </div>
    </section>
  );
}
