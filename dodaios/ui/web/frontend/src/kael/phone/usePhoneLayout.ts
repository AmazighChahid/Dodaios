import { useEffect, useState } from "react";

/** Below Tailwind's `md`: the width where the shell stops being a desktop window. */
export const PHONE_QUERY = "(max-width: 767px)";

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
 * Pins the page to what the person actually sees, so the caption never leaves the screen.
 *
 * A phone's keyboard, address bar and rubber-band scroll move the visual viewport
 * inside the layout viewport; a `position: fixed` caption stays with the layout one
 * and slides out of sight. This publishes the visual viewport's top and height as
 * `--kael-vtop` / `--kael-vh` (phone.css lays the shell and the caption out on
 * them) and scrolls the page back to its origin whenever the browser moved it.
 */
export function usePhoneViewport(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const sync = () => {
      root.style.setProperty("--kael-vh", `${Math.round(viewport?.height ?? window.innerHeight)}px`);
      root.style.setProperty("--kael-vtop", `${Math.round(viewport?.offsetTop ?? 0)}px`);
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    };
    sync();
    viewport?.addEventListener("resize", sync);
    viewport?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", sync);
    window.addEventListener("scroll", sync);
    return () => {
      viewport?.removeEventListener("resize", sync);
      viewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
      window.removeEventListener("scroll", sync);
      root.style.removeProperty("--kael-vh");
      root.style.removeProperty("--kael-vtop");
    };
  }, [active]);
}
