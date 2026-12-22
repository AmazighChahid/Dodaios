import { useCallback, useEffect } from "react";

import { hydrateSttLanguage, interpolateName, useSttLanguage, useT, useUiLanguage } from "@/i18n";
import { useEventStore } from "@/store/events";
import french from "./fr.json";

/** The app's setting of the language spoken to it is read once per page, and only when it decides. */
let asked = false;

function isFrench(code: string | undefined): boolean {
  return /^fr\b/i.test(code ?? "");
}

function lookup(key: string): string | null {
  let node: unknown = french;
  for (const part of key.split(".")) {
    if (!node || typeof node !== "object") return null;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : null;
}

/**
 * `useT` for the screens of the Kael layer whose reader is French.
 *
 * The app has no French interface, so a French speaker's is left on its
 * default, English. These screens then speak French: when the browser is in
 * French, or when French is the language set for what is said to the app
 * (Settings, Languages). An interface set to another language keeps it, and a
 * text missing from `fr.json` falls back to the interface's.
 */
export function useKaelT(): (key: string) => string {
  const t = useT();
  const ui = useUiLanguage();
  const spoken = useSttLanguage();
  const assistantName = useEventStore((s) => s.assistantName);
  const browser = isFrench(navigator.language);
  useEffect(() => {
    if (ui !== "en" || browser || asked) return;
    asked = true;
    void hydrateSttLanguage();
  }, [ui, browser]);
  const speaksFrench = ui === "en" && (browser || isFrench(spoken));
  return useCallback((key: string) => {
    const text = speaksFrench ? lookup(key) : null;
    return text === null ? t(key) : interpolateName(text, assistantName);
  }, [t, speaksFrench, assistantName]);
}
