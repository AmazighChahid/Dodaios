/**
 * Clear the assistant's whole conversation (`/clear` in its chat, hook in
 * components/agentchat/ChatCommands.tsx; the eraser at the end of the topic
 * chips). After the person confirms: the model starts fresh, the thread shows
 * no message, notice, question or chip from before, every topic is archived
 * and a message still waiting on a topic question is dropped unsent
 * (`clear_conversation` in `dodaios_kael/topics/service.py`).
 *
 * Nothing is deleted (every chat stays in the session archive) and nothing is
 * stopped: the confirmation says how many topics still work, and they finish.
 *
 * The confirmation draws in a root of its own on the page, so `/clear` asks
 * the same way wherever the assistant's composer stands.
 */
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { create } from "zustand";
import { fill, useT } from "@/i18n";
import { Button } from "@/components/ui/button";
import { clearConversation, useTopicsStore } from "./topicsStore";
import { useTopicThreadStore } from "./topicThread";

interface Ask {
  /** Topics still working when the person was asked. */
  running: number;
  /** The shipped fresh start, for a backend without the Kael route. */
  fallback: () => Promise<void>;
  done: () => void;
}

const useClearAsk = create<{ ask: Ask | null }>(() => ({ ask: null }));

let mounted = false;

function mountOnce(): void {
  if (mounted || typeof document === "undefined") return;
  mounted = true;
  const host = document.createElement("div");
  host.dataset.kaelClear = "";
  document.body.appendChild(host);
  createRoot(host).render(<ClearConfirm />);
}

/**
 * Ask the person, then clear the conversation; resolves once the question is
 * closed (cleared or cancelled). `fallback` is the shipped fresh start, used
 * when the backend has no clear route (Kael's patches off).
 */
export async function clearKaelConversation(fallback: () => Promise<void>): Promise<void> {
  if (useClearAsk.getState().ask) return; // already asking
  // A fresh read, so the count of topics still at work is the current one.
  await useTopicsStore.getState().refresh();
  const running = useTopicsStore.getState().overview.topics.filter((topic) => topic.state === "running").length;
  mountOnce();
  await new Promise<void>((resolve) => {
    useClearAsk.setState({
      ask: {
        running,
        fallback,
        done: () => {
          useClearAsk.setState({ ask: null });
          resolve();
        },
      },
    });
  });
}

/** Clear on the server, then show the conversation empty on this device at once. */
async function runClear(fallback: () => Promise<void>): Promise<void> {
  const result = await clearConversation();
  if (result === null) {
    await fallback();
    return;
  }
  useTopicThreadStore.setState({ filter: null, unread: {} });
  await useTopicsStore.getState().refresh();
}

function ClearConfirm() {
  const t = useT();
  const ask = useClearAsk((s) => s.ask);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!ask) return;
    setBusy(false);
    setFailed(false);
    // The safe answer has the focus: Enter alone never clears.
    cancelRef.current?.focus();
  }, [ask]);

  useEffect(() => {
    if (!ask || busy) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") ask.done();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [ask, busy]);

  if (!ask) return null;
  const confirm = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await runClear(ask.fallback);
      ask.done();
    } catch (err) {
      console.info("The conversation could not be cleared.", err);
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !busy) ask.done();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="kael-clear-title"
        aria-describedby="kael-clear-body"
        data-testid="kael-clear-confirm"
        className="w-full max-w-[440px] rounded-xl border border-border bg-card p-5 text-sm text-foreground shadow-lg"
      >
        <h2 id="kael-clear-title" className="text-base font-semibold text-foreground-strong">
          {t("kael.clear.title")}
        </h2>
        <p id="kael-clear-body" className="mt-2 text-muted-foreground">
          {t("kael.clear.body")}
        </p>
        {ask.running > 0 && (
          <p data-testid="kael-clear-running" className="mt-2 font-medium">
            {fill(t(ask.running === 1 ? "kael.clear.running_one" : "kael.clear.running_other"), { count: ask.running })}
          </p>
        )}
        {failed && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {t("kael.clear.failed")}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button ref={cancelRef} variant="outline" size="sm" disabled={busy} onClick={() => ask.done()} data-testid="kael-clear-cancel">
            {t("kael.clear.cancel")}
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void confirm()} data-testid="kael-clear-go">
            {t("kael.clear.confirm")}
          </Button>
        </div>
      </div>
    </div>
  );
}
