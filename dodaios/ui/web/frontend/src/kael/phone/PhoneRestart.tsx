import { useEffect, useState } from "react";
import { useRestartApp } from "@/hooks/useRestartApp";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

/** How long the armed "Confirm restart?" state waits for the second tap. */
const CONFIRM_WINDOW_MS = 4000;

/**
 * Restart button at the foot of the phone drawer.
 *
 * On a phone the desktop restart controls are absent, so the owner, who reaches the
 * app from his phone, had no way to restart it after an install. The server only
 * accepts a restart issued by a click in a browser session (lifecycle_guard), which
 * is what this is: two deliberate taps, the first arming "Confirm restart?". It
 * reuses `useRestartApp`, so running missions still answer 409 and arm the
 * "restart anyway" override instead of being killed silently.
 */
export function PhoneRestart() {
  const t = useT();
  const { restart, restarting, forceArmed } = useRestartApp();
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), CONFIRM_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [armed]);

  function onClick() {
    if (restarting) return;
    if (!armed && !forceArmed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    void restart();
  }

  const label = restarting
    ? `${t("topbar.restart")}…`
    : forceArmed
      ? t("topbar.restart_force")
      : armed
        ? t("topbar.restart_confirm")
        : t("topbar.restart");

  return (
    <div className="shrink-0 border-t border-border p-2">
      <button
        type="button"
        data-testid="phone-restart"
        data-armed={armed || forceArmed}
        onClick={onClick}
        disabled={restarting}
        className={cn(
          "w-full rounded-md px-3 py-2.5 text-sm font-medium transition-colors disabled:opacity-60",
          armed || forceArmed
            ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
            : "text-muted-foreground hover:bg-muted",
        )}
      >
        {label}
      </button>
    </div>
  );
}
