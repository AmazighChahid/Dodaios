import { PHONE_QUERY } from "./usePhoneLayout";

/** Largest a note may be (the route refuses more than 4 KB). */
const NOTE_CHARS = 3500;

function sizeOf(selector: string): string {
  const element = document.querySelector(selector);
  if (!element) return "none";
  const box = element.getBoundingClientRect();
  return `${Math.round(box.width)}x${Math.round(box.height)}`;
}

/** The bundle this page runs. */
export function buildName(): string {
  return document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.src.split("/").pop() ?? "";
}

/** What this page measured about itself: which build, how wide, which layout it chose. */
export function clientNote(): Record<string, unknown> {
  const viewport = window.visualViewport;
  return {
    build: buildName(),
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

/** Sends one note to `<data dir>/kael/client-reports.jsonl`; whether it got there. */
export async function postReport(note: Record<string, unknown>): Promise<boolean> {
  try {
    const body = JSON.stringify(note);
    if (body.length > NOTE_CHARS) return false;
    // `keepalive`: a note that leaves as the page is put away still arrives.
    const response = await fetch("/api/missions/kael/client-report", { method: "POST", body, credentials: "same-origin", keepalive: true });
    return response.ok;
  } catch {
    // Offline or not signed in: the report is a convenience, the caller may try again.
    return false;
  }
}

/** Sends the page's own note; a failure is silent (never a dependency). */
export async function sendClientNote(): Promise<void> {
  await postReport(clientNote());
}
