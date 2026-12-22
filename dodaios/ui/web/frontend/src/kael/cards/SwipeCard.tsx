import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

/** Past this many pixels, or thrown faster than this, the card goes; below, it springs back. */
const THRESHOLD_PX = 90;
const FLICK_PX_PER_MS = 0.5;
const FLICK_MIN_PX = 30;
/** A finger that has moved less than this may still be scrolling, or tapping. */
const LOCK_PX = 10;
const LEAVE_MS = 240;

/** What keeps its own gesture: a drag that starts there never moves the card. */
const OWN_GESTURE = "button, a, input, textarea, select, pre, [contenteditable='true'], [data-no-swipe]";

interface Drag { id: number; x: number; y: number; lastX: number; lastAt: number; speed: number; moving: boolean }

/**
 * One card of the pair. In front, it follows the finger or the mouse sideways
 * and leaves through `side`; the other waits behind it. `onLeave` is called
 * as the finger lifts; a browser may not count the end of a drag as a gesture
 * that allows sound, so nothing there depends on it (`dictation.ts`).
 */
export function SwipeCard({ front, side, onLeave, label, testId, children }: {
  front: boolean;
  side: "left" | "right";
  /** Takes the card out of the front; false when it has to stay. */
  onLeave: () => boolean;
  label: string;
  testId: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const wasFront = useRef(front);

  // It leaves whatever took it out of the front: the finger, a button, a key.
  // Before the paint, so it goes on from where the finger let it go.
  useLayoutEffect(() => {
    // Not a prop React 18 knows; behind, nothing of it can be focused or tapped.
    if (box.current) box.current.inert = !front;
    const left = wasFront.current && !front;
    wasFront.current = front;
    if (box.current) box.current.style.transform = "";
    if (!left) { setLeaving(false); return; }
    setLeaving(true);
    const timer = window.setTimeout(() => setLeaving(false), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [front]);

  const release = (event: PointerEvent<HTMLElement>, gone: boolean) => {
    const held = drag.current;
    if (!held || held.id !== event.pointerId) return;
    drag.current = null;
    const node = box.current;
    if (!node) return;
    node.dataset.dragging = "false";
    if (!held.moving) return;
    const towards = (side === "left" ? -1 : 1) * (event.clientX - held.x);
    const speed = (side === "left" ? -1 : 1) * held.speed;
    const thrown = towards > THRESHOLD_PX || (towards > FLICK_MIN_PX && speed > FLICK_PX_PER_MS);
    if (gone || !thrown || !onLeave()) node.style.transform = "";
  };

  return (
    <section
      ref={box}
      aria-label={label}
      aria-hidden={!front}
      data-testid={testId}
      data-place={front ? "front" : leaving ? "leaving" : "behind"}
      data-side={side}
      className="kael-card absolute inset-0 flex select-none flex-col overflow-hidden rounded-[28px] border border-border bg-card text-foreground shadow-float"
      onPointerDown={(event) => {
        dragged.current = false;
        if (!front || drag.current || event.button !== 0) return;
        if (event.target instanceof Element && event.target.closest(OWN_GESTURE)) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, lastAt: event.timeStamp, speed: 0, moving: false };
      }}
      onPointerMove={(event) => {
        const held = drag.current;
        const node = box.current;
        if (!held || !node || held.id !== event.pointerId) return;
        const dx = event.clientX - held.x;
        const dy = event.clientY - held.y;
        if (!held.moving) {
          if (Math.abs(dy) > LOCK_PX && Math.abs(dy) >= Math.abs(dx)) { drag.current = null; return; }
          if (Math.abs(dx) < LOCK_PX) return;
          held.moving = true;
          dragged.current = true;
          node.setPointerCapture(event.pointerId);
          node.dataset.dragging = "true";
        }
        const elapsed = event.timeStamp - held.lastAt;
        if (elapsed > 0) held.speed = (event.clientX - held.lastX) / elapsed;
        held.lastX = event.clientX;
        held.lastAt = event.timeStamp;
        // The other way there is nothing: the card gives a little and holds.
        const shift = (side === "left") === (dx < 0) ? dx : dx * 0.15;
        node.style.transform = `translate3d(${shift}px, 0, 0) rotate(${shift * 0.03}deg)`;
      }}
      onPointerUp={(event) => release(event, false)}
      onPointerCancel={(event) => release(event, true)}
      // A drag that ends on something tappable is not a tap on it.
      onClickCapture={(event) => {
        if (!dragged.current) return;
        dragged.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {children}
    </section>
  );
}
