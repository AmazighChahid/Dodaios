import { Suspense, lazy, useEffect, useState } from "react";
import type { VoiceState } from "@/store/events";

// The shader is only needed once a call starts (the call window loads the same way).
const CallAurora = lazy(() => import("./CallAurora").then((module) => ({ default: module.CallAurora })));

/**
 * The aurora behind the docked voice call card and the composer (hook in
 * components/home/ChatStage.tsx, inside `CallDock`). Mounted from the first
 * call on and kept, so it can fade out by itself when the call ends instead of
 * vanishing; renders nothing before any call.
 */
export function CallAuroraSlot({ active, state }: { active: boolean; state: VoiceState | "ringing" | "connecting" | "idle" }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (active) setMounted(true);
  }, [active]);
  if (!mounted && !active) return null;
  return (
    <Suspense fallback={null}>
      <CallAurora active={active} state={state as VoiceState | "ringing"} />
    </Suspense>
  );
}
