// Kael's replies drop their bubbles and run across this column (plainReplies.css).
import "./plainReplies.css";

/**
 * The width of the Dodaios chat column, shared by every piece that forms it:
 * the message thread, the topic chips bar, the composer and the call dock,
 * so they stay aligned.
 *
 * Upstream caps the column at 720 px, which leaves wide empty bands on each
 * side of a large window. Here the column follows the window, keeping only
 * its own side padding, up to a bound wide enough that a laptop or a desktop
 * window shows no bands; only a very large monitor stops it, so a line never
 * runs the full width of a huge screen.
 *
 * A literal class string: Tailwind only generates classes it finds whole in
 * the sources.
 */
export const KAEL_CHAT_COLUMN = "max-w-[1800px]";
