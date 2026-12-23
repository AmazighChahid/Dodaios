import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, GalleryHorizontalEnd, X } from "lucide-react";

import { useKaelT } from "@/kael/french/useKaelT";
import { isReading, startReading, stopReading, stopReadingForMicrophone, unlockSound, useReading } from "@/kael/reader/replyReader";
import { useTopicsStore } from "@/kael/topics/topicsStore";
import { setReloadHold } from "@/lib/reloadHold";
import type { AgentChatStoreHook } from "@/store/agentChat";
import { useEventStore } from "@/store/events";
import { chatActivity } from "./activity";
import { leaveCall, startCall, useCallStore } from "./call";
import { CallCard } from "./CallCard";
import { closeCards, showCall, showCards, useCardsStore } from "./cardsStore";
import { finishListening, putBack, startListening, stopListening, takeText } from "./dictation";
import { reserveMicrophone } from "./microphone";
import type { OpenedBy } from "./micTrace";
import { KaelCard, type Blank, type ShownReply } from "./KaelCard";
import { MyCard } from "./MyCard";
import { openRequests, openTopicQuestions, openWork, readThread, replyWords, type Reply } from "./replies";
import { SwipeCard } from "./SwipeCard";
import "./cards.css";

/** The device's clock and the app's are not the same one to the second. */
const CLOCK_ROOM_MS = 2_000;
/** Nothing runs this long after a message left: the card stops saying "working". */
const SILENT_AFTER_MS = 60_000;

const NOTHING: never[] = [];
const NO_DECISION = () => {};

/** The phone sleeps after a minute without a touch, and a page asleep neither reads nor listens. */
function useAwake(): void {
  useEffect(() => {
    if (!navigator.wakeLock) return;
    let lock: WakeLockSentinel | null = null;
    let left = false;
    const hold = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (left) await next.release();
        else lock = next;
      } catch (error) {
        // Refused (battery saver): everything works, the screen may sleep.
        console.info("The screen could not be kept awake.", error);
      }
    };
    void hold();
    document.addEventListener("visibilitychange", hold);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", hold);
      lock?.release().catch((error: unknown) => console.info("The screen lock could not be released.", error));
    };
  }, []);
}

function useVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const read = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, []);
  return visible;
}

/**
 * The voice screen over the whole page (`cardsStore`). It opens on the
 * conversation (`CallCard.tsx`), which stays there when the call is hung up. A
 * small button leads to the cards: the assistant's, read aloud by itself, and
 * the person's, with the microphone. Left goes to the microphone, right comes
 * back; the arrow keys and the mouse do the same. What is said on them goes
 * through the chat's own `send`, as if typed. "Conversation" comes back from them.
 */
export default function CardScreen({ chat }: { chat: AgentChatStoreHook }) {
  const t = useKaelT();
  const lang = t("trace_report.locale");
  const assistantName = useEventStore((s) => s.assistantName);
  const thread = useCardsStore((s) => s.thread);
  const overview = useTopicsStore((s) => s.overview);
  const items = thread?.items ?? NOTHING;
  const { replies, running } = useMemo(() => readThread(items), [items]);
  const seenMs = useCardsStore((s) => s.seenMs);
  const requests = useMemo(() => openRequests(items), [items]);
  const topicQuestions = useMemo(() => openTopicQuestions(items, overview), [items, overview]);
  const calling = useCardsStore((s) => s.mode === "call");
  const callOn = useCallStore((s) => s.phase === "opening" || s.phase === "live");
  const visible = useVisible();
  useAwake();
  const asked = requests.length + topicQuestions.length > 0;

  const openedAt = useRef(Date.now());
  const work = useMemo(() => (calling ? openWork(items, openedAt.current - CLOCK_ROOM_MS) : NOTHING), [calling, items]);
  const doing = useMemo(() => (calling ? chatActivity(items, work, replies, asked, seenMs - CLOCK_ROOM_MS) : "rest"),
    [calling, items, work, replies, asked, seenMs]);
  const [mine, setMine] = useState(false);
  const [shown, setShown] = useState<Reply | null>(null);
  /** Replies that ended since the screen opened and were not on the card yet, oldest first. */
  const [queue, setQueue] = useState<Reply[]>([]);
  /** The reply to read as soon as the page may sound. */
  const [toRead, setToRead] = useState<Reply | null>(null);
  const [sending, setSending] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [note, setNote] = useState<"send_failed" | "heard_nothing" | null>(null);
  /** When the last message left and no reply came yet; null otherwise. */
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [silent, setSilent] = useState(false);
  const [started, setStarted] = useState(false);
  const known = useRef(new Set<string>());
  const seenRunning = useRef(new Set<string>());
  const sendingNow = useRef(false);
  /** A conversation ran since the card last changed. */
  const talked = useRef(false);

  const words = useCallback((reply: Reply) => replyWords(reply, t, lang), [t, lang]);
  const read = useCallback((reply: Reply) => startReading(`card:${reply.id}`, words(reply)), [words]);
  const { phase } = useReading(shown ? `card:${shown.id}` : "");
  const beingRead = phase === "loading" || phase === "reading";

  // The first look at the conversation: its latest reply is the card, and is read.
  useEffect(() => {
    if (started || !thread || thread.opening) return;
    setStarted(true);
    for (const reply of replies) known.current.add(reply.id);
    for (let index = replies.length - 1; index >= 0; index -= 1) {
      if (!words(replies[index])) continue;
      setShown(replies[index]);
      // In the conversation the voice is the call's.
      if (!calling) setToRead(replies[index]);
      return;
    }
  }, [started, thread, replies, words, calling]);

  // A new version of the page waits until the conversation is left: it would cut the call, or the drive.
  useEffect(() => {
    setReloadHold("kael-conversation", calling);
    return () => setReloadHold("kael-conversation", false);
  }, [calling]);

  // Replies that end from now on wait their turn; older ones that load late do not count.
  useEffect(() => {
    if (!started) return;
    for (const id of running) seenRunning.current.add(id);
    const fresh: Reply[] = [];
    for (const reply of replies) {
      if (known.current.has(reply.id)) continue;
      known.current.add(reply.id);
      const isNew = seenRunning.current.has(reply.id) || (reply.endedMs !== null && reply.endedMs > openedAt.current - CLOCK_ROOM_MS);
      // One that ended without a word matters only to somebody who waits for it.
      if (isNew && (words(reply) || reply.failed || sentAt !== null)) fresh.push(reply);
    }
    if (fresh.length) setQueue((waiting) => [...waiting, ...fresh]);
  }, [started, replies, running, words, sentAt]);

  // The next reply takes the card once the one before has been heard, never over the microphone.
  useEffect(() => {
    if (calling) { talked.current = true; return; }
    if (talked.current) {
      talked.current = false;
      const latest = queue.at(-1);
      if (latest) {
        // The conversation told what came of each: the card shows the latest, and reads it on a tap.
        setQueue([]);
        setShown(latest);
        setSentAt(null);
        return;
      }
    }
    if (mine || beingRead || toRead || finishing || !queue.length) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    setShown(next);
    // One that ended before the message left is not its answer.
    setSentAt((at) => (at !== null && next.endedMs !== null && next.endedMs < at - CLOCK_ROOM_MS ? at : null));
    if (words(next)) setToRead(next);
  }, [calling, mine, beingRead, toRead, finishing, queue, words]);

  // Without a tap: the one on Live allowed the sound. A hidden page has none, so it waits.
  useEffect(() => {
    if (!toRead || mine || calling || !visible) return;
    setToRead(null);
    read(toRead);
  }, [toRead, mine, calling, visible, read]);

  const busy = Boolean(thread?.busy) || running.length > 0;
  useEffect(() => {
    setSilent(false);
    if (sentAt === null || busy || sending || topicQuestions.length) return;
    const timer = window.setTimeout(() => setSilent(true), SILENT_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [sentAt, busy, sending, topicQuestions.length]);

  const toMine = useCallback((by: OpenedBy): boolean => {
    if (mine) return false;
    stopReadingForMicrophone();
    setToRead(null);
    setNote(null);
    setMine(true);
    startListening(by);
    return true;
  }, [mine]);

  const toKael = useCallback((): boolean => {
    if (!mine || finishing) return false;
    stopListening();
    reserveMicrophone();
    unlockSound();
    setNote(null);
    setMine(false);
    return true;
  }, [mine, finishing]);

  /** Whatever was dictated stays on the person's card; the way back is to the assistant's. */
  const converse = () => {
    if (calling || finishing) return;
    setToRead(null);
    setNote(null);
    setMine(false);
    showCall(chat);
  };

  const send = async () => {
    if (sendingNow.current) return;
    sendingNow.current = true;
    // This tap allows the sound of the answer, however long it takes.
    unlockSound(true);
    setNote(null);
    setFinishing(true);
    try {
      // Words may be missing after a failure: the card says so and the person decides.
      if (!(await finishListening())) return;
      if (useCardsStore.getState().chat !== chat) return;
      const text = takeText();
      if (!text) { setNote("heard_nothing"); return; }
      reserveMicrophone();
      setMine(false);
      setShown(null);
      setSentAt(Date.now());
      setSending(true);
      const result = await chat.getState().send(text).catch((error: unknown) => {
        console.warn("The message of the voice cards was not sent.", error);
        return "failed" as const;
      });
      if (result === "failed" || (result === undefined && chat.getState().lastError)) {
        stopReading();
        putBack(text);
        setSentAt(null);
        setNote("send_failed");
        setMine(true);
      }
    } finally {
      sendingNow.current = false;
      setFinishing(false);
      setSending(false);
    }
  };

  // The keys of a computer; a field being written in keeps its own.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const field = event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true'], [data-no-swipe]");
      if (event.key === "Escape") (callOn ? leaveCall : closeCards)();
      else if (field || calling) return;
      else if (event.key === "ArrowLeft") toMine("key");
      else if (event.key === "ArrowRight") toKael();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toMine, toKael, calling, callOn]);

  // The app under the cards takes no key and no tap while they are open.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const app = document.getElementById("root");
    const before = document.activeElement;
    if (app) app.inert = true;
    box.current?.focus({ preventScroll: true });
    return () => {
      if (app) app.inert = false;
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);

  const card: ShownReply | null = shown ? { id: shown.id, words: words(shown), failed: shown.failed } : null;
  const blank: Blank = !started ? "opening" : sending ? "sending"
    : silent ? "silent" : sentAt !== null || busy ? "working" : "empty";
  const title = t("kael.cards.title");

  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      data-testid="kael-cards"
      data-card={calling ? "call" : mine ? "mine" : "kael"}
      className="fixed inset-0 z-[125] flex flex-col overflow-hidden bg-background text-foreground outline-none"
      style={{
        paddingTop: "max(0.5rem, env(safe-area-inset-top))",
        paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
        paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
        paddingRight: "max(0.75rem, env(safe-area-inset-right))",
      }}
    >
      <header className="mx-auto flex h-14 w-full max-w-[600px] shrink-0 items-center justify-between gap-2">
        {mine ? (
          <button type="button" onClick={toKael} disabled={finishing} data-testid="kael-cards-back"
            className="flex h-12 min-w-0 touch-manipulation items-center gap-2 rounded-full px-3 text-base font-medium active:bg-secondary disabled:opacity-50">
            <ArrowLeft aria-hidden className="h-5 w-5 shrink-0" />
            <span className="truncate">{t(asked ? "kael.cards.see_request" : "kael.cards.back")}</span>
          </button>
        ) : calling ? (
          <button type="button" onClick={showCards} data-testid="kael-call-to-cards"
            className="flex h-12 min-w-0 touch-manipulation items-center gap-2 rounded-full px-3 text-base text-muted-foreground active:bg-secondary">
            <GalleryHorizontalEnd aria-hidden className="h-5 w-5 shrink-0" />
            <span className="truncate">{t("kael.cards.call.cards")}</span>
          </button>
        ) : <span className="truncate px-3 text-base font-semibold">{assistantName}</span>}
        <button type="button" onClick={closeCards} aria-label={t("kael.cards.close")} title={t("kael.cards.close")} data-testid="kael-cards-close"
          className="flex h-12 w-12 shrink-0 touch-manipulation items-center justify-center rounded-full bg-secondary active:opacity-80">
          <X aria-hidden className="h-6 w-6" />
        </button>
      </header>
      <main className="relative mx-auto min-h-0 w-full max-w-[600px] flex-1 md:max-h-[860px]">
        {calling ? (
          <CallCard t={t} doing={doing} work={work} requests={requests} topicQuestions={topicQuestions} onDecide={thread?.onDecide ?? NO_DECISION}
            onStart={() => void startCall(chat)} onHangUp={leaveCall} />
        ) : (<>
          <SwipeCard front={!mine} side="left" onLeave={() => toMine("swipe")} label={assistantName} testId="kael-cards-kael">
            <KaelCard t={t} reply={card} blank={blank} workingSince={sentAt ?? openedAt.current} working={busy && !sending}
              requests={requests} topicQuestions={topicQuestions} onDecide={thread?.onDecide ?? NO_DECISION}
              onListen={() => { if (shown && !isReading(`card:${shown.id}`)) read(shown); }} onStop={stopReading} onReply={() => toMine("reply")} onConverse={converse} />
          </SwipeCard>
          <SwipeCard front={mine} side="right" onLeave={toKael} label={t("kael.cards.edit")} testId="kael-cards-mine">
            <MyCard t={t} front={mine} busy={finishing} note={note ? t(`kael.cards.${note}`) : null} onSend={() => void send()} onConverse={converse} />
          </SwipeCard>
        </>)}
      </main>
    </div>,
    document.body,
  );
}
