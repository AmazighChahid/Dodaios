import { useEffect, useRef, useState } from "react";
import { AudioLines, HelpCircle, Loader2, Mic, Square, Volume2 } from "lucide-react";

import { AgentChatStoreProvider } from "@/components/agentchat/AgentChatStoreContext";
import { ApprovalActionCard } from "@/components/agentchat/actionCard/ApprovalActionCard";
import { ChatMarkdown } from "@/components/agentchat/ChatMarkdown";
import { CredentialCard } from "@/components/agentchat/CredentialCard";
import { REPLY_PROSE } from "@/components/agentchat/LeadReply";
import { QuestionCard } from "@/components/agentchat/QuestionCard";
import type { NoticeItem } from "@/components/agentchat/reduce";
import { useReading } from "@/kael/reader/replyReader";
import { answerTopicQuestion, openTopicsExcept, useTopicsStore } from "@/kael/topics/topicsStore";
import { fill } from "@/i18n";
import { cn } from "@/lib/utils";
import type { Thread } from "./cardsStore";
import type { Request } from "./replies";

type T = (key: string) => string;

/** What the card has to show when there is no reply on it. */
export type Blank = "opening" | "empty" | "sending" | "working" | "silent";

export interface ShownReply {
  id: string;
  words: string;
  failed: boolean;
}

/** "Topic X or a new subject?" for a message the router could not place, answered with one tap. */
function TopicQuestion({ item, t }: { item: NoticeItem; t: T }) {
  const overview = useTopicsStore((s) => s.overview);
  const refresh = useTopicsStore((s) => s.refresh);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const suggested = String(item.data.topic_id ?? "");
  const title = String(item.data.title ?? "");
  const answer = async (choice: "topic" | "new", topicId = "") => {
    setBusy(true);
    setFailed(false);
    try {
      await answerTopicQuestion(String(item.data.question_id ?? ""), choice, topicId);
      await refresh();
    } catch (error) {
      console.warn("The topic of a message could not be set.", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const choice = "min-h-12 max-w-full touch-manipulation truncate rounded-full border border-border bg-background px-5 text-base font-medium active:bg-secondary disabled:opacity-50";
  return (
    <div data-testid="kael-cards-topic-question" className="flex flex-col gap-3 rounded-2xl border border-border p-4">
      <p className="text-base text-muted-foreground [overflow-wrap:anywhere]">{item.text}</p>
      <p className="flex items-start gap-2 text-lg font-medium leading-7">
        <HelpCircle aria-hidden className="mt-1 h-5 w-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">{fill(t("kael.cards.topic_question"), { title })}</span>
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void answer("topic")} className={choice}>{title}</button>
        <button type="button" disabled={busy} onClick={() => void answer("new")} className={cn(choice, "border-dashed")}>{t("kael.cards.topic_new")}</button>
        {openTopicsExcept(overview, suggested).map((topic) => (
          <button key={topic.topic_id} type="button" disabled={busy} onClick={() => void answer("topic", topic.topic_id)} className={cn(choice, "text-muted-foreground")}>{topic.title}</button>
        ))}
      </div>
      {failed && <p role="alert" className="text-base text-destructive">{t("kael.cards.topic_failed")}</p>}
    </div>
  );
}

/** What waits for the person: "topic X or a new subject?", questions, permissions, accesses. */
export function Asked({ t, requests, topicQuestions, onDecide }: { t: T; requests: Request[]; topicQuestions: NoticeItem[]; onDecide: Thread["onDecide"] }) {
  return (
    <div data-no-swipe className="mb-6 flex select-text flex-col gap-3">
      <p role="status" className="text-lg font-semibold">{t("kael.cards.waiting_you")}</p>
      {topicQuestions.map((item) => <TopicQuestion key={item.id} item={item} t={t} />)}
      {requests.map((request) => <RequestCard key={request.block.callId} request={request} onDecide={onDecide} />)}
    </div>
  );
}

/** Starts a spoken conversation; the same button on both cards. */
export function ConversationButton({ t, onClick, disabled = false }: { t: T; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} data-testid="kael-cards-conversation"
      className="flex h-16 w-full shrink-0 touch-manipulation items-center justify-center gap-3 rounded-full border border-border bg-secondary px-4 text-lg font-medium text-foreground active:opacity-80 disabled:opacity-60">
      <AudioLines aria-hidden className="h-6 w-6" />
      {t("kael.cards.call.start")}
    </button>
  );
}

function RequestCard({ request, onDecide }: { request: Request; onDecide: Thread["onDecide"] }) {
  const { block, store } = request;
  const card = block.credential ? <CredentialCard credential={block.credential} />
    : block.question ? <QuestionCard question={block.question} />
      : <ApprovalActionCard block={block} onDecide={onDecide} />;
  // A topic's call is answered in that topic's own session.
  return store ? <AgentChatStoreProvider store={store}>{card}</AgentChatStoreProvider> : card;
}

export function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return <span aria-hidden className="tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}

/**
 * The assistant's card: the reply as the chat shows it, while GPT-Live reads
 * it; or what it is doing, or what it needs from the person.
 */
export function KaelCard({ t, reply, blank, workingSince, working, requests, topicQuestions, onDecide, onListen, onStop, onReply, onConverse }: {
  t: T;
  reply: ShownReply | null;
  blank: Blank;
  workingSince: number;
  /** The assistant works while an earlier reply is on the card. */
  working: boolean;
  requests: Request[];
  topicQuestions: NoticeItem[];
  onDecide: Thread["onDecide"];
  onListen: () => void;
  onStop: () => void;
  onReply: () => void;
  onConverse: () => void;
}) {
  const { phase, error } = useReading(reply ? `card:${reply.id}` : "");
  const scroller = useRef<HTMLDivElement>(null);
  const asked = requests.length + topicQuestions.length;
  // A new reply, or something asked, is read from its top.
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [reply?.id, asked]);

  const reading = phase === "loading" || phase === "reading";
  const waiting = blank === "sending" || blank === "working" || blank === "opening";
  const status = phase === "loading" ? t("kael.cards.loading")
    : phase === "reading" ? t("kael.cards.reading")
      : working ? t("kael.cards.working_more") : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} data-testid="kael-cards-reply" className="scrollbar-jarvis min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-6">
        {asked > 0 && <Asked t={t} requests={requests} topicQuestions={topicQuestions} onDecide={onDecide} />}
        {reply ? (
          reply.words
            ? <div className={cn(REPLY_PROSE, "text-[18px] leading-[29px]")}><ChatMarkdown text={reply.words} /></div>
            : <p className="text-lg leading-7 text-muted-foreground">{t(reply.failed ? "kael.cards.failed" : "kael.cards.no_words")}</p>
        ) : (
          <div role="status" data-testid="kael-cards-blank" data-blank={blank}
            className="flex h-full min-h-40 flex-col items-center justify-center gap-4 px-2 text-center text-xl leading-8 text-muted-foreground">
            {waiting && <Loader2 aria-hidden className="h-9 w-9 animate-spin text-foreground motion-reduce:animate-none" />}
            <p>{t(`kael.cards.${blank}`)}</p>
            {blank === "working" && <Clock since={workingSince} />}
          </div>
        )}
        {reply?.words && reply.failed && <p className="mt-4 text-base text-destructive">{t("kael.cards.failed")}</p>}
      </div>

      <div className="flex shrink-0 flex-col gap-3 border-t border-border px-5 pb-5 pt-3">
        <div className="flex min-h-6 items-center justify-center text-center text-base">
          {phase === "error" && error
            ? <p role="alert" data-testid="kael-cards-voice-error" className="text-destructive">{t(`kael.reader.error.${error}`)}</p>
            : <p aria-live="polite" className="flex items-center gap-2 text-muted-foreground">
              {(phase === "loading" || (!reading && working)) && <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
              {status}
            </p>}
        </div>
        <div className="flex items-center gap-3">
          {reply?.words && (
            <button type="button" onClick={reading ? onStop : onListen} data-testid="kael-cards-listen"
              className="flex h-16 flex-1 touch-manipulation items-center justify-center gap-2 rounded-full border border-border bg-background px-4 text-lg font-medium active:bg-secondary">
              {reading ? <Square aria-hidden className="h-5 w-5 fill-current" /> : <Volume2 aria-hidden className="h-6 w-6" />}
              {t(reading ? "kael.cards.stop" : phase === "error" ? "kael.cards.retry" : "kael.cards.listen")}
            </button>
          )}
          <button type="button" onClick={onReply} data-testid="kael-cards-answer"
            className="flex h-16 flex-1 touch-manipulation items-center justify-center gap-2 rounded-full bg-foreground px-4 text-lg font-medium text-background active:opacity-85">
            <Mic aria-hidden className="h-6 w-6" />
            {t("kael.cards.reply")}
          </button>
        </div>
        <ConversationButton t={t} onClick={onConverse} />
      </div>
    </div>
  );
}
