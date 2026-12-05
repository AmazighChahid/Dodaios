import { useEffect, useState } from "react";
import { useRestartApp } from "@/hooks/useRestartApp";
import { useT } from "@/i18n";

/** How long the armed "Confirm restart?" state waits for the second tap. */
const CONFIRM_WINDOW_MS = 4000;

/**
 * A restart the owner can always reach, in two deliberate taps.
 *
 * Upstream only shows a restart control during an update or for a setting that needs
 * one, so after a manual install the owner had no way to restart the app. The server
 * accepts a restart only from a click in a browser session (lifecycle_guard), which
 * is what this is. It wraps `useRestartApp`, so running missions still answer 409 and
 * arm the "restart anyway" override instead of being killed silently.
 */
export function useTwoTapRestart() {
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

  return { onClick, label, restarting, armed: armed || forceArmed };
}
