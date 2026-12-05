import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { PetMark } from "@/components/pets/PetMark";
import { useEventStore } from "@/store/events";
import { NEUTRAL_ASSISTANT_NAME } from "@/lib/assistantNameCache";
import { useChatCollapseStore } from "./collapseStore";

/**
 * Lets the main conversation be folded down to a bar (hook in views/HomeView.tsx,
 * around the conversation's column).
 *
 * The column is never unmounted nor moved: folded, it only loses its height and
 * its visibility, so what is typed, a running call and the reading position stay
 * as they were, and the node window can still borrow the conversation. Where the
 * conversation is not the assistant's own (an agent's chat, the browser stage)
 * `enabled` is false and the column is drawn as shipped.
 */
export function ChatCollapse({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const t = useT();
  const stored = useChatCollapseStore((s) => s.collapsed);
  const toggle = useChatCollapseStore((s) => s.toggle);
  const assistantName = useEventStore((s) => s.assistantName);
  const collapsed = enabled && stored;

  const ownName = assistantName.trim();
  const name = ownName && ownName !== NEUTRAL_ASSISTANT_NAME ? ownName : t("sidebar.conversation");

  return (
    <>
      <div
        data-testid="kael-chat-body"
        data-collapsed={collapsed}
        aria-hidden={collapsed}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-col",
          collapsed ? "pointer-events-none invisible h-0 flex-none overflow-hidden" : "flex-1",
        )}
      >
        {enabled && !collapsed && (
          <button
            type="button"
            onClick={toggle}
            title={t("kael.chat_collapse.collapse")}
            aria-label={t("kael.chat_collapse.collapse")}
            aria-expanded
            data-testid="kael-chat-collapse"
            className={cn(
              "absolute right-3 top-2 z-20 inline-flex h-8 w-8 items-center justify-center rounded-md",
              "text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            )}
          >
            <ChevronDown aria-hidden className="h-4 w-4" />
          </button>
        )}
        {children}
      </div>
      {collapsed && (
        <button
          type="button"
          onClick={toggle}
          title={t("kael.chat_collapse.expand")}
          aria-label={`${name} — ${t("kael.chat_collapse.expand")}`}
          aria-expanded={false}
          data-testid="kael-chat-expand"
          className={cn(
            "mx-auto mb-4 mt-auto flex w-full max-w-md items-center gap-3 rounded-2xl border border-border",
            "bg-card px-3 py-2 text-left shadow-sm transition-colors hover:border-border-strong hover:bg-secondary",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <PetMark size={32} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground-strong">{name}</span>
          <ChevronUp aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      )}
    </>
  );
}
