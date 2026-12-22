import type { TurnItem } from "@/components/agentchat/reduce";
import { planViewsOf } from "@/components/agentchat/agentPlan";
import type { Translate } from "@/components/agentchat/traceEntries";
import { buildThreadRows, foldFinished } from "@/components/agentic/threads/threadWork";
import { speakableText } from "@/lib/readAloud";

/**
 * The words of a reply that are read aloud.
 *
 * The final text of a turn is what stands in view once its work is folded:
 * the same rule as the thread's own fold (`foldFinished`), so what is heard
 * is what is read. Prose written between two steps, thoughts, calls and the
 * person's mid-turn messages are not part of it.
 */
export function finalReply(turn: TurnItem, t: Translate, lang: string): string {
  const rows = buildThreadRows(turn.blocks, { t, lang, status: turn.status, plans: planViewsOf([turn]) });
  return foldFinished(rows).answer
    .flatMap((row) => (row.kind === "text" ? [row.text.trim()] : []))
    .filter(Boolean)
    .join("\n\n");
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** The rule under a table's header: `|---|:--:|`. */
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

function cells(row: string): string {
  // An escaped bar belongs to its cell; it is a sign, so it is not said either.
  const said = row.replace(/\\\|/g, " ").split("|")
    .map((cell) => cell.trim())
    .filter(Boolean)
    .join(", ");
  return said && !/[.!?…]$/.test(said) ? `${said}.` : said;
}

/** Tables as sentences, one per row, so their words are heard and their signs are not. */
function tablesAsSentences(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  let table = false;
  lines.forEach((line, index) => {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      out.push(line);
      return;
    }
    if (mark) fence = mark;
    const rule = (text: string | undefined) => text !== undefined && text.includes("|") && TABLE_RULE.test(text);
    if (!mark && line.includes("|") && (table || rule(lines[index + 1]))) {
      table = true;
      if (!rule(line)) out.push(cells(line));
      return;
    }
    table = false;
    out.push(line);
  });
  return out.join("\n");
}

/**
 * Markdown as it is said: code blocks and web addresses are left out, a link
 * is read by its name, a table row by its cells, and no markup sign is spoken.
 */
export function spokenWords(markdown: string): string {
  return speakableText(tablesAsSentences(markdown));
}
