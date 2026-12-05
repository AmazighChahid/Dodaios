import { useTwoTapRestart } from "@/kael/restart/useTwoTapRestart";
import { cn } from "@/lib/utils";

/** Restart button at the foot of the phone drawer, where the desktop controls are absent. */
export function PhoneRestart() {
  const { onClick, label, restarting, armed } = useTwoTapRestart();

  return (
    <div className="shrink-0 border-t border-border p-2">
      <button
        type="button"
        data-testid="phone-restart"
        data-armed={armed}
        onClick={onClick}
        disabled={restarting}
        className={cn(
          "w-full rounded-md px-3 py-2.5 text-sm font-medium transition-colors disabled:opacity-60",
          armed ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "text-muted-foreground hover:bg-muted",
        )}
      >
        {label}
      </button>
    </div>
  );
}
