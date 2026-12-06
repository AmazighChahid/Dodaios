import { useEffect, useState } from "react";

/**
 * A phone: a window below Tailwind's `md`, or a touch device whose screen is that small.
 * The second clause keeps the phone layout when the browser lies about the page's width:
 * Safari's "Request Desktop Website" lays the page out at 980 px on an iPhone, and a phone
 * turned sideways is wider than 767 px. Keep in step with the `@media` line of phone.css.
 */
export const PHONE_QUERY = "(max-width: 767px), (max-device-width: 767px) and (pointer: coarse)";

/**
 * The phone's viewport: the screen's own width, and no zoom. A zoom (iOS zooms on focusing a
 * field, a double tap zooms too) leaves the app wider than the screen, with a sideways scroll
 * and no easy way back. `maximum-scale` stops the focus zoom on every field, contenteditable
 * ones included; `user-scalable=no` stops the pinch wherever the browser honours it (a home
 * screen app does; a Safari tab keeps its pinch, a platform limit). index.html ships the
 * desktop value; usePhoneViewport swaps this one in while the window is a phone.
 */
export const PHONE_VIEWPORT = "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no";

function matches(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
}

/** Whether the window is phone-sized; follows rotation and window resizes. */
export function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(PHONE_QUERY);
    const onChange = () => setPhone(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return phone;
}

/**
 * Keeps the app inside what the person actually sees, so the caption never leaves the screen.
 *
 * A phone's keyboard shrinks the visual viewport and the browser may pan it inside the
 * layout viewport. This publishes the visual viewport's height and top as `--kael-vh` /
 * `--kael-vtop`; phone.css gives the body that height and moves it by that top with a
 * transform (no layout), so the caption, the drawer and every dialog, all inside the body,
 * ride along. Nothing here fights the browser's own scrolling: an event burst is folded
 * into one write per frame, an unchanged value is not written, and the page is never
 * scrolled back by hand (an earlier version did, and the page jumped as the keyboard opened).
 */
export function usePhoneViewport(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    // The page is exactly the screen's width and never zooms (see PHONE_VIEWPORT). This also
    // undoes a phone shown as a desktop site (page laid out far wider than the screen), so the
    // page is not drawn at 40 % and every control is not a speck. Set on mount, before any
    // field can be focused; the shipped value comes back when the window stops being a phone.
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const shipped = meta?.content ?? null;
    if (meta && meta.content !== PHONE_VIEWPORT) meta.content = PHONE_VIEWPORT;
    let frame = 0;
    let height = "";
    let top = "";
    const write = () => {
      frame = 0;
      const nextHeight = `${Math.round(viewport?.height ?? window.innerHeight)}px`;
      const nextTop = `${Math.max(0, Math.round(viewport?.offsetTop ?? 0))}px`;
      if (nextHeight !== height) root.style.setProperty("--kael-vh", (height = nextHeight));
      if (nextTop !== top) root.style.setProperty("--kael-vtop", (top = nextTop));
    };
    const schedule = () => {
      if (frame === 0) frame = window.requestAnimationFrame(write);
    };
    write();
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("orientationchange", schedule);
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      if (meta && shipped !== null) meta.content = shipped;
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("orientationchange", schedule);
      root.style.removeProperty("--kael-vh");
      root.style.removeProperty("--kael-vtop");
    };
  }, [active]);
}
