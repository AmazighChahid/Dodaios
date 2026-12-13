import { createContext, useContext } from "react";

import { isSteerRow, type ThreadRow } from "@/components/agentic/threads/threadWork";

/**
 * The work of a running turn, folded in the assistant's conversation.
 *
 * A thread of the Agentic IDE shows a running turn's work open: every call,
 * thought and message that came back while it works is a line of its own,
 * and only a finished turn folds it behind "Worked for 1m 30s". In the
 * assistant's conversation the person reads on a phone, and a long turn's
 * open log ("run_shell: …", "… finished. Result: {…}") pushed the words
 * meant for them out of view. There the work is folded while the turn runs
 * too, behind one closed "Working for 4m 29s" line in the place the
 * "Worked for" line takes once it is over; a tap opens it. What stays out of
 * the fold: the words the assistant writes (streaming in, and the messages
 * it writes between two steps), what the person said mid-turn, the
 * sub-agents it started, and a card that waits for the person; the live line
 * at the foot of the turn (its pet, clock and tokens) stays too. The card
 * listing the files the turn edited ("2 files edited", +/- per file) is part
 * of the work: it moves into the fold, running or finished, and shows when
 * the fold is opened.
 *
 * This module holds the context `kael/threadlook/threadLook.tsx` turns on for
 * the assistant's conversation; it imports nothing from ThreadTimeline, which
 * reads it (hooks in `ThreadTurn`, kael/HOOKS.md), so the two never import
 * each other.
 */
export const ThreadLookContext = createContext(false);

/** The running turn's work folds: the thread look is on and the turn runs. */
export function useLiveFold(running: boolean): boolean {
  return useContext(ThreadLookContext) && running;
}

/** The edited-files card goes into the turn's fold: the thread look is on and the turn has a fold. */
export function useFilesInFold(folded: boolean): boolean {
  return useContext(ThreadLookContext) && folded;
}

/**
 * A running turn's rows split into its folded work and what stays in view:
 * every line of prose it wrote, in its order. Without the fold the whole
 * turn stays open, as a thread draws it.
 */
export function liveRows(rows: ThreadRow[], fold: boolean): { work: ThreadRow[]; answer: ThreadRow[] } {
  if (!fold) return { work: rows, answer: [] };
  const prose = (row: ThreadRow) => row.kind === "text" && !isSteerRow(row);
  return { work: rows.filter((row) => !prose(row)), answer: rows.filter(prose) };
}
