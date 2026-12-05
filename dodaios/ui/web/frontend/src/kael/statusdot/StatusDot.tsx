import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import "./statusdot.css";

/** What a conversation is doing: orange while it works, green once it finished and was not read. */
export type DotKind = "working" | "unseen";

/**
 * The pastille on a conversation row. Same dot in every list (the assistant's row, the
 * coding threads, a folded project, a team), so the two states read the same everywhere.
 * Extra attributes (role, label, test ids) pass through to the span.
 */
export function StatusDot({ kind, className, ...rest }: { kind: DotKind } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...rest}
      className={cn(
        "inline-block h-2.5 w-2.5 shrink-0 rounded-full",
        kind === "working"
          ? "bg-[hsl(var(--kael-working))] motion-safe:animate-pulse"
          : "bg-[hsl(var(--kael-unread))]",
        className,
      )}
    />
  );
}
