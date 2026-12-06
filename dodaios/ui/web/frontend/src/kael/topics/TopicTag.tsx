/**
 * The composer's topic tag on the main conversation: where the next message
 * goes. "Auto" lets the router decide (as before the tag); a topic sends
 * straight into its session; "New topic" opens one. The tag follows the
 * selected chip and the Reply of a message, and can be changed on its own
 * (`target` in `topicThread.ts`, which does the sending).
 *
 * Hook: the assistant composer's row in components/agentchat/AgentComposer.tsx,
 * beside the permission pick (kael/HOOKS.md).
 */
import { useMemo } from "react";
import { Plus, Sparkles } from "lucide-react";

import { useAgentChat } from "@/components/agentchat/AgentChatStoreContext";
import { COMPOSER_CONTROL_CLASS } from "@/components/agentchat/ComposerBrainPicker";
import { Combobox, type ComboboxGroup } from "@/components/ui/combobox";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { NEW_TOPIC, useTopicColours, useTopicThreadStore } from "./topicThread";
import { useTopicsStore } from "./topicsStore";

/** The Combobox value of "Auto" (the store says `null`). */
const AUTO = "kael:auto";

function Dot({ colour }: { colour?: string }) {
  return <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: colour ?? "currentColor" }} />;
}

export function TopicTag() {
  const t = useT();
  const activeId = useAgentChat((s) => s.activeSessionId);
  const overview = useTopicsStore((s) => s.overview);
  const target = useTopicThreadStore((s) => s.target);
  const colours = useTopicColours();

  const open = useMemo(
    () => overview.topics
      .filter((topic) => !topic.archived)
      // The chips' order: a topic keeps its place when it moves.
      .sort((a, b) => a.created_ms - b.created_ms || a.topic_id.localeCompare(b.topic_id)),
    [overview.topics],
  );
  const groups = useMemo<ComboboxGroup[]>(() => [
    {
      id: "auto",
      options: [{
        value: AUTO,
        label: t("kael.topics.tag_auto"),
        description: t("kael.topics.tag_auto_hint"),
        icon: <Sparkles aria-hidden className="h-3.5 w-3.5 shrink-0" />,
      }],
    },
    ...(open.length ? [{
      id: "topics",
      label: t("kael.topics.heading"),
      options: open.map((topic) => ({
        value: topic.topic_id,
        label: topic.title,
        icon: <Dot colour={colours.get(topic.topic_id)} />,
      })),
    }] : []),
    {
      id: "new",
      options: [{
        value: NEW_TOPIC,
        label: t("kael.topics.new_topic"),
        description: t("kael.topics.tag_new_hint"),
        icon: <Plus aria-hidden className="h-3.5 w-3.5 shrink-0" />,
      }],
    },
  ], [open, colours, t]);

  // Only on the main conversation: any other chat has no topics to send into.
  if (!overview.session_id || activeId !== overview.session_id) return null;
  const value = target ?? AUTO;
  const label = value === AUTO
    ? t("kael.topics.tag_auto")
    : value === NEW_TOPIC
      ? t("kael.topics.new_topic")
      : open.find((topic) => topic.topic_id === value)?.title ?? t("kael.topics.tag_auto");
  return (
    <span title={`${t("kael.topics.tag_label")}: ${label}`} className="inline-flex min-w-0 shrink-0">
      <Combobox
        value={value}
        groups={groups}
        onChange={(next) => useTopicThreadStore.getState().setTarget(next === AUTO ? null : next)}
        ariaLabel={`${t("kael.topics.tag_label")}: ${label}`}
        fallbackLabel={label}
        testId="kael-topic-tag"
        triggerHint={false}
        chevron={false}
        panelMinWidth={240}
        className={cn(
          COMPOSER_CONTROL_CLASS,
          "max-w-[136px] gap-1 px-1.5 text-xs text-muted-foreground [@container(max-width:420px)]:max-w-[96px]",
          value !== AUTO && "text-foreground",
        )}
      />
    </span>
  );
}
