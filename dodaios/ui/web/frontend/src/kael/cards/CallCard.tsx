import { useEffect, useRef } from "react";
import { Loader2, Mic, MicOff } from "lucide-react";

import type { NoticeItem } from "@/components/agentchat/reduce";
import { fill } from "@/i18n";
import { readVoiceInputLevel } from "@/lib/voiceInputLevel";
import { cn } from "@/lib/utils";
import { useEventStore } from "@/store/events";
import { useSettled, type Activity } from "./activity";
import { useCallStore } from "./call";
import type { Thread } from "./cardsStore";
import { Asked, Clock } from "./KaelCard";
import type { Request, Work } from "./replies";
import { activityColour, KaelSpectrum, MySpectrum } from "./Spectrum";

/** What the microphone looks like: the keys of `kael.cards.call.me` in the locales. */
type Ear = "off" | "opening" | "heard" | "live" | "reconnecting" | "paused" | "failed";

/** Lines of work under way shown at once: the rest is a number. */
const WORK_LINES = 2;

/**
 * The one control of the conversation: a tap starts it, the next hangs up.
 * Off is a grey outline with the microphone crossed out; full blue means that
 * the person is heard, and its halo follows their voice. An arc turns around
 * it while the connection is made.
 */
function BigMic({ t, ear, small, onTap }: { t: (key: string) => string; ear: Ear; small: boolean; onTap: () => void }) {
  const halo = useRef<HTMLSpanElement>(null);
  const heard = ear === "heard" || ear === "live";
  useEffect(() => {
    if (!heard) return;
    const timer = window.setInterval(() => halo.current?.style.setProperty("--level", String(readVoiceInputLevel())), 90);
    return () => window.clearInterval(timer);
  }, [heard]);
  const on = ear !== "off" && ear !== "failed";
  const connecting = ear === "opening" || ear === "heard" || ear === "reconnecting";
  const Icon = on && ear !== "paused" ? Mic : MicOff;
  const label = t(on ? "kael.cards.call.hang_up" : ear === "failed" ? "kael.cards.retry" : "kael.cards.mic_on");
  return (
    <button type="button" onClick={onTap} aria-pressed={on} aria-label={label} title={label} data-testid="kael-call-mic" data-ear={ear}
      className={cn("group relative flex aspect-square shrink-0 touch-manipulation select-none items-center justify-center rounded-full outline-none",
        "focus-visible:ring-4 focus-visible:ring-accent/40", small ? "h-[min(8rem,17dvh)]" : "h-[min(15rem,29dvh)]")}>
      {heard && <span ref={halo} aria-hidden className="kael-call-ring absolute inset-0 rounded-full bg-accent/25" />}
      <span aria-hidden className={cn("absolute inset-0 rounded-full border-[6px] transition-colors duration-200 group-active:opacity-80",
        heard ? "border-accent bg-accent"
          : ear === "failed" ? "border-destructive bg-transparent"
            : on ? "border-accent/35 bg-accent/10" : "border-muted-foreground/45 bg-transparent")} />
      {connecting && (
        <span aria-hidden className={cn("absolute rounded-full border-[6px] border-transparent border-t-accent animate-spin motion-reduce:animate-none",
          heard ? "-inset-4" : "inset-0")} />
      )}
      <Icon aria-hidden strokeWidth={1.75} className={cn("relative h-[42%] w-[42%]",
        heard ? "text-accent-foreground" : ear === "failed" ? "text-destructive" : on ? "text-accent" : "text-muted-foreground")} />
    </button>
  );
}

/** What is under way, call or no call: a line each, the longest running first. */
function UnderWay({ t, work }: { t: (key: string) => string; work: Work[] }) {
  const more = work.length - WORK_LINES;
  return (
    <ul data-testid="kael-cards-call-work" className="flex w-full flex-col gap-1.5 text-base text-muted-foreground">
      {work.slice(0, WORK_LINES).map(({ id, text, sinceMs }) => (
        <li key={id} className="flex items-center gap-2.5">
          <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
          <span className="min-w-0 flex-1 truncate">{text || t("kael.cards.call.work_own")}</span>
          <Clock since={sinceMs} />
        </li>
      ))}
      {more > 0 && <li className="text-center">{fill(t("kael.cards.call.more"), { count: String(more) })}</li>}
    </ul>
  );
}

/**
 * The conversation, made to be understood in a glance while driving: one big
 * microphone that starts and hangs up, the person's voice as a spectrum, and
 * under it the assistant's, which says by its colour, shape and movement what
 * it is doing, with one large word. It stays when the call is over, so that one
 * tap goes on. What is said is not written here; the messages are in the chat.
 */
export function CallCard({ t, doing, work, requests, topicQuestions, onDecide, onStart, onHangUp }: {
  t: (key: string) => string;
  /** What goes on in the chat. */
  doing: Activity;
  work: Work[];
  requests: Request[];
  topicQuestions: NoticeItem[];
  onDecide: Thread["onDecide"];
  onStart: () => void;
  onHangUp: () => void;
}) {
  const { phase, error, asking, heard, topic } = useCallStore();
  const voice = useEventStore((s) => s.voiceState);
  const failed = phase === "failed";
  const asked = requests.length + topicQuestions.length > 0;

  let ear: Ear = phase === "off" || phase === "failed" ? phase : heard ? "heard" : "opening";
  if (phase === "live") {
    ear = voice === "paused" ? "paused" : voice === "listening" || voice === "speaking" || voice === "thinking" ? "live" : "reconnecting";
  }

  // The voice first: what is heard and what is seen agree.
  let now = doing;
  const quiet = doing === "rest" || doing === "finished" || doing === "failed";
  if (phase === "live" && voice === "speaking") now = "speaking";
  else if (phase === "live" && voice === "thinking" && quiet) now = "thinking";
  else if (phase === "opening" && quiet) now = "connecting";
  const activity = useSettled(now);

  return (
    <section data-testid="kael-cards-call" data-phase={phase}
      className="absolute inset-0 flex flex-col items-center overflow-hidden rounded-[28px] border border-border bg-card px-6 text-center text-foreground shadow-float">
      <div className={cn("flex w-full flex-col items-center justify-center ", asked ? "shrink-0 gap-2.5 pb-3 pt-6" : "min-h-0 flex-1 gap-[min(1.25rem,2dvh)] py-6")}>
        {topic && phase !== "off" && !failed && !asked
          && <p className="max-w-full truncate text-base text-muted-foreground">{fill(t("kael.cards.call.topic"), { title: topic })}</p>}
        <BigMic t={t} ear={ear} small={asked} onTap={phase === "off" || failed ? onStart : onHangUp} />
        {failed
          ? <p role="alert" data-testid="kael-cards-call-error" className="max-w-sm text-lg leading-7">{t(`kael.cards.call.error.${error ?? "unavailable"}`)}</p>
          : <p role="status" className={cn("text-2xl font-semibold leading-8", (ear === "off" || ear === "paused") && "text-muted-foreground")}>
            {t(asking ? "kael.cards.mic_asking" : `kael.cards.call.me.${ear}`)}
          </p>}
        <MySpectrum on={ear === "heard" || ear === "live"} className={asked ? "h-10 w-full" : "h-[min(5.5rem,10dvh)] w-full"} />
        <KaelSpectrum activity={activity} className={asked ? "h-10 w-full" : "h-[min(6rem,11dvh)] w-full"} />
        <p role="status" data-testid="kael-call-doing"
          className={cn("max-w-full truncate font-bold", asked ? "text-2xl leading-8" : "text-4xl leading-[2.75rem]", activityColour(activity))}>
          {t(`kael.cards.call.kael.${activity}`)}
        </p>
        {work.length > 0 && !asked && <UnderWay t={t} work={work} />}
      </div>
      {asked && (
        <div className="scrollbar-jarvis min-h-0 w-full flex-1 overflow-y-auto overscroll-contain pt-2 text-left">
          <Asked t={t} requests={requests} topicQuestions={topicQuestions} onDecide={onDecide} />
        </div>
      )}
    </section>
  );
}
