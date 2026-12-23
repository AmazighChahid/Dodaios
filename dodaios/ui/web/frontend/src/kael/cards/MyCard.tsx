import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowUp, Keyboard, Loader2, Mic } from "lucide-react";

import { cn } from "@/lib/utils";
import { ConversationButton } from "./KaelCard";
import { editText, micLevel, setWritten, startListening, useDictation, wholeText } from "./dictation";
import type { OpenedBy } from "./micTrace";

/** Speech is quiet on a linear scale: this brings it into the meter's range. */
const LEVEL_GAIN = 9;
/** A keyboard on the screen, with its own dictation key. */
const TOUCH = "(pointer: coarse)";
const BIG_BUTTON = "flex min-h-14 w-full touch-manipulation items-center justify-center gap-3 rounded-full px-5 py-2 text-base font-medium active:opacity-80 disabled:opacity-60";
const BARS = [0.45, 0.75, 1, 0.75, 0.45];

/** What the card says about the microphone while it is not off. */
const MIC_STATE = {
  opening: "mic_opening", asking: "mic_asking", listening: "mic_open", recovering: "mic_recovering", closing: "mic_closing",
} as const;

/** Bars that move with the voice: the sign that the microphone really hears. */
function Meter() {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const timer = window.setInterval(() => {
      box.current?.style.setProperty("--level", String(Math.min(1, micLevel() * LEVEL_GAIN)));
    }, 90);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span ref={box} aria-hidden className="flex h-6 items-center gap-1">
      {BARS.map((share, index) => (
        <span key={index} className="kael-mic-bar h-6 w-1 rounded-full bg-accent" style={{ "--share": share } as CSSProperties} />
      ))}
    </span>
  );
}

/**
 * The person's card: the transcript above, the button that sends in the
 * middle, the microphone below. A pause sends nothing; a tap on the text
 * closes the microphone and lets it be corrected.
 */
export function MyCard({ t, front, busy, note, onSend, onConverse }: {
  t: (key: string) => string;
  front: boolean;
  /** The last words are being written, or the message leaves. */
  busy: boolean;
  /** A sentence about the last attempt to send, or null. */
  note: string | null;
  onSend: () => void;
  onConverse: () => void;
}) {
  const dictation = useDictation();
  const { phase, error, written } = dictation;
  const text = wholeText(dictation);
  const [editing, setEditing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const caret = useRef<number | null>(null);

  useEffect(() => { if (!front) setEditing(false); }, [front]);
  // The newest words stay in view while they arrive.
  useLayoutEffect(() => {
    if (!editing && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [text, editing]);
  // Last words added at the end must not take the cursor away from where the person corrects.
  useLayoutEffect(() => {
    const node = field.current;
    if (!node || document.activeElement !== node || caret.current === null || node.selectionStart === caret.current) return;
    node.setSelectionRange(caret.current, caret.current);
  }, [written]);

  const edit = () => {
    if (busy) return;
    editText();
    caret.current = null;
    setEditing(true);
  };
  const listen = (by: OpenedBy) => {
    setEditing(false);
    startListening(by);
  };
  const listening = phase === "listening";
  const canSend = !busy && (listening || phase === "recovering" || text.trim() !== "");
  // The microphone failed, or waits for a permission: the two ways on, side by side.
  const stuck = !busy && !editing && (phase === "asking" || (phase === "off" && error !== null));
  const sentence = note ?? (error ? t(`kael.cards.mic_error.${error}`) : null);

  return (
    <div className="flex min-h-0 flex-1 flex-col px-5 pb-5 pt-5">
      <div className="flex min-h-0 flex-1 flex-col">
        {editing && window.matchMedia(TOUCH).matches && (
          <p data-testid="kael-cards-keyboard-hint" className="flex shrink-0 items-center gap-2 px-1 pb-3 text-base leading-6">
            <Mic aria-hidden className="h-5 w-5 shrink-0 text-accent" />
            {t("kael.cards.keyboard_hint")}
          </p>
        )}
        {editing ? (
          <textarea
            ref={field}
            autoFocus
            value={written}
            readOnly={busy}
            onChange={(event) => { caret.current = event.target.selectionStart; setWritten(event.target.value); }}
            onSelect={(event) => { caret.current = event.currentTarget.selectionStart; }}
            aria-label={t("kael.cards.edit")}
            data-testid="kael-cards-text"
            className="min-h-0 w-full flex-1 select-text resize-none rounded-2xl border border-border bg-background p-4 text-lg leading-7 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        ) : (
          <div
            ref={scroller}
            role="button"
            tabIndex={0}
            aria-label={text ? `${t("kael.cards.edit_hint")}: ${text}` : t("kael.cards.edit")}
            onClick={edit}
            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); edit(); } }}
            data-testid="kael-cards-transcript"
            className="scrollbar-jarvis min-h-0 flex-1 cursor-text overflow-y-auto overscroll-contain rounded-2xl p-4 text-xl leading-8 outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-ring"
          >
            {text ? <p className="whitespace-pre-wrap">{text}</p> : <p className="text-muted-foreground">{t("kael.cards.speak")}</p>}
          </div>
        )}
        <div className="flex h-11 shrink-0 items-center justify-between gap-3 px-1 text-sm text-muted-foreground">
          {editing
            ? <button type="button" onClick={() => setEditing(false)} className="h-11 touch-manipulation rounded-lg px-3 font-medium text-foreground">{t("kael.cards.done_editing")}</button>
            : <span className="px-3">{text ? t("kael.cards.edit_hint") : ""}</span>}
          {written && phase === "off" && !busy && (
            <button type="button" onClick={() => setWritten("")} data-testid="kael-cards-clear" className="h-11 touch-manipulation rounded-lg px-3">{t("kael.cards.clear")}</button>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-col items-center gap-2 py-3">
        <button
          type="button"
          onClick={onSend}
          disabled={!canSend}
          aria-label={t("kael.cards.send")}
          data-testid="kael-cards-send"
          className={cn(
            "flex h-28 w-28 touch-manipulation items-center justify-center rounded-full transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring",
            canSend ? "bg-foreground text-background" : "bg-secondary text-muted-foreground",
          )}
        >
          {busy ? <Loader2 aria-hidden className="h-11 w-11 animate-spin motion-reduce:animate-none" /> : <ArrowUp aria-hidden className="h-12 w-12" strokeWidth={2.25} />}
        </button>
        <span aria-hidden className="text-base font-medium">{t("kael.cards.send")}</span>
      </div>

      <div className={cn("flex flex-col items-center justify-center gap-3 text-center", editing ? "shrink-0" : "min-h-0 flex-1 basis-0")}>
        {sentence && <p role="alert" data-testid="kael-cards-note" className="max-w-sm text-base leading-6 text-destructive">{sentence}</p>}
        {phase === "off" ? !stuck && (
          <button type="button" onClick={() => listen("button")} disabled={busy} data-testid="kael-cards-mic"
            className="flex h-14 touch-manipulation items-center gap-2 rounded-full border border-border bg-background px-6 text-base font-medium active:bg-secondary disabled:opacity-60">
            <Mic aria-hidden className="h-5 w-5" />
            {t("kael.cards.mic_on")}
          </button>
        ) : (
          <p role="status" data-testid="kael-cards-mic-state" data-phase={phase} className="flex h-14 items-center gap-3 text-base text-muted-foreground">
            {listening ? <Meter /> : <Loader2 aria-hidden className="h-5 w-5 animate-spin motion-reduce:animate-none" />}
            {t(`kael.cards.${MIC_STATE[phase]}`)}
          </p>
        )}
        {stuck && (
          <div className="flex w-full max-w-sm flex-col gap-3">
            <button type="button" onClick={() => listen("retry")} data-testid="kael-cards-mic-retry" className={cn(BIG_BUTTON, "bg-secondary text-foreground")}>
              <Mic aria-hidden className="h-5 w-5 shrink-0" />
              {t("kael.cards.mic_retry")}
            </button>
            <button type="button" onClick={edit} data-testid="kael-cards-write" className={cn(BIG_BUTTON, "border border-border bg-background text-foreground")}>
              <Keyboard aria-hidden className="h-5 w-5 shrink-0" />
              {t("kael.cards.write_instead")}
            </button>
          </div>
        )}
      </div>
      {/* The keyboard takes half the screen: the text keeps what is left. */}
      {!editing && <div className="shrink-0 pt-3"><ConversationButton t={t} onClick={onConverse} disabled={busy} /></div>}
    </div>
  );
}
