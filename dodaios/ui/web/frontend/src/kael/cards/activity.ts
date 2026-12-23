/**
 * What the assistant does, as one word for somebody who does not read: taken
 * from the chat's own turns and tool calls, never from a clock. Nothing of
 * what it thinks or touches is in it.
 */
import { useEffect, useRef, useState } from "react";

import type { TimelineItem, ToolBlock, TurnItem } from "@/components/agentchat/reduce";
import { traceAction } from "@/components/agentchat/traceActivity";
import { bareToolName, commandBinary, withoutCd } from "@/components/agentchat/traceEntries";
import type { Reply, Work } from "./replies";

/** The keys of `kael.cards.call.kael` in the locales. */
export type Activity =
  | "connecting" | "speaking" | "waiting" | "thinking" | "searching" | "working" | "finished" | "failed" | "rest";
type Doing = Extract<Activity, "thinking" | "searching" | "working">;

/** Programs that only look. */
const LOOKING = new Set([
  "cat", "head", "tail", "less", "wc", "ls", "tree", "find", "fd", "grep", "egrep", "rg", "ag", "sed", "awk", "cut", "sort", "uniq",
  "jq", "stat", "file", "du", "df", "ps", "pwd", "which", "echo", "printf", "date", "diff", "true",
  "get-content", "get-childitem", "select-string", "type", "dir",
]);
const LOOKING_GIT = new Set(["log", "status", "diff", "show", "blame", "grep", "ls-files", "rev-parse", "branch"]);

/** A tool says in its name whether it changes something; that word wins over one that looks. */
const CHANGES = new Set([
  "add", "agent", "apply", "await", "create", "delegate", "delete", "edit", "generate", "install", "merge", "message", "post", "publish",
  "push", "restart", "run", "send", "set", "spawn", "start", "stop", "switch", "task", "update", "upload", "write",
]);
const LOOKS = new Set([
  "browse", "describe", "explore", "fetch", "find", "get", "grep", "glob", "inspect", "list", "lookup", "ls", "memory", "query", "read",
  "recall", "screenshot", "search", "status", "view", "web",
]);
/** The assistant's own notes on what it plans. */
const PLANS = new Set(["todo", "todos", "plan"]);

function commandOf(input: unknown): string {
  const record = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const command = record.command ?? record.cmd ?? record.script;
  // Some runners give the words of the command: the last one is what the shell runs.
  return Array.isArray(command) ? String(command.at(-1) ?? "") : typeof command === "string" ? command : "";
}

function onlyLooks(command: string): boolean {
  const wrapped = /^\S*\b(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(command.trim());
  const text = withoutCd(wrapped ? wrapped[2] : command)
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "x")
    .replace(/\d?>&\d|\d?>\s*\/dev\/null/g, "");
  if (!text.trim() || />/.test(text)) return false;
  return text.split(/&&|\|\|?|;|\n/).map((part) => part.trim()).filter(Boolean).every((part) => {
    const program = commandBinary(part).toLowerCase();
    if (program === "cd") return true;
    if (program === "git") return LOOKING_GIT.has(/\bgit\s+(?:-C\s+\S+\s+)?([a-z-]+)/.exec(part)?.[1] ?? "");
    if (program === "find") return !/\s-(delete|exec\w*|ok\w*)\b/.test(part);
    return LOOKING.has(program) && !(program === "sed" && /\s-\w*i/.test(part));
  });
}

function toolDoing(block: ToolBlock): Doing {
  switch (traceAction(block.name)) {
    case "command": return onlyLooks(commandOf(block.input)) ? "searching" : "working";
    case "edit": case "write": return "working";
    case "read": case "list": case "search": return "searching";
  }
  const words = bareToolName(block.name).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
  if (words.some((word) => PLANS.has(word))) return "thinking";
  if (words.some((word) => CHANGES.has(word))) return "working";
  return words.some((word) => LOOKS.has(word)) ? "searching" : "working";
}

function turnDoing(turn: TurnItem): Doing {
  const open = turn.blocks.filter((block): block is ToolBlock => block.kind === "tool" && block.output === null);
  // Between two calls, the last one still says what it is about, until it thinks or writes again.
  const last = turn.blocks.at(-1);
  const calls = open.length ? open : last?.kind === "tool" ? [last] : [];
  const doing = calls.map(toolDoing);
  if (doing.includes("working") || turn.waitingOn?.length || turn.backgroundTasks?.length) return "working";
  return doing.includes("searching") ? "searching" : "thinking";
}

/** What goes on in the chat; `sinceMs`: an answer that ended before is no news. */
export function chatActivity(
  items: readonly TimelineItem[], work: readonly Work[], replies: readonly Reply[], waitsForPerson: boolean, sinceMs: number,
): Activity {
  if (waitsForPerson) return "waiting";
  const doing: Doing[] = [];
  for (const item of items) {
    if (item.type === "turn" && item.status === "running" && !item.provisional) doing.push(turnDoing(item));
  }
  if (doing.includes("working") || work.some((one) => one.state === "agents")) return "working";
  if (doing.includes("searching")) return "searching";
  if (doing.length || work.length) return "thinking";
  let latest: Reply | null = null;
  for (const reply of replies) {
    // One the person stopped is not an outcome.
    if (reply.item.type === "turn" && reply.item.status === "cancelled") continue;
    if (reply.endedMs !== null && reply.endedMs > sinceMs && reply.endedMs >= (latest?.endedMs ?? 0)) latest = reply;
  }
  return latest ? (latest.failed ? "failed" : "finished") : "rest";
}

/** How long one kind of work stays on screen before another: calls of a tenth of a second would only flicker. */
const SETTLE_MS = 1_200;
const DOING: ReadonlySet<Activity> = new Set<Activity>(["thinking", "searching", "working"]);

/** `activity`, without the flicker between two kinds of work; every other change shows at once. */
export function useSettled(activity: Activity): Activity {
  const [shown, setShown] = useState(activity);
  const since = useRef(performance.now());
  useEffect(() => {
    if (activity === shown) return;
    const show = () => { since.current = performance.now(); setShown(activity); };
    const wait = DOING.has(activity) && DOING.has(shown) ? SETTLE_MS - (performance.now() - since.current) : 0;
    if (wait <= 0) { show(); return; }
    const timer = window.setTimeout(show, wait);
    return () => window.clearTimeout(timer);
  }, [activity, shown]);
  return shown;
}
