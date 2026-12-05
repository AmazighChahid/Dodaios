import { PHONE_QUERY } from "./usePhoneLayout";

/** Largest a note may be (the route refuses more than 4 KB). */
const NOTE_CHARS = 3500;

function sizeOf(selector: string): string {
  const element = document.querySelector(selector);
  if (!element) return "none";
  const box = element.getBoundingClientRect();
  return `${Math.round(box.width)}x${Math.round(box.height)}`;
}

/** What this page measured about itself: which build, how wide, which layout it chose. */
export function clientNote(): Record<string, unknown> {
  const viewport = window.visualViewport;
  return {
    build: document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.src.split("/").pop() ?? "",
    phoneLayout: window.matchMedia(PHONE_QUERY).matches,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    devicePixelRatio: window.devicePixelRatio,
    visualViewportScale: viewport?.scale ?? null,
    coarsePointer: window.matchMedia("(pointer: coarse)").matches,
    viewportMeta: document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content ?? "",
    bodyPosition: getComputedStyle(document.body).position,
    drawerRailButton: sizeOf('[data-testid="phone-drawer"] [data-testid="sidebar-rail"] button'),
    desktopRailButton: sizeOf('[data-testid="sidebar"] [data-testid="sidebar-rail"] button'),
    captionButton: sizeOf('[data-testid="window-caption"] button'),
    userAgent: navigator.userAgent.slice(0, 200),
  };
}

/** Sends one note; a failure is silent (the report is a convenience, never a dependency). */
export async function sendClientNote(): Promise<void> {
  try {
    const body = JSON.stringify(clientNote()).slice(0, NOTE_CHARS);
    await fetch("/api/missions/kael/client-report", { method: "POST", body, credentials: "same-origin" });
  } catch {
    /* offline or not signed in */
  }
}
