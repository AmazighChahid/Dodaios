import { useEffect, useRef, type ReactNode } from "react";
import { Sidebar, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_RAIL_WIDTH } from "@/components/layout/Sidebar";
import { cn } from "@/lib/utils";
import { useEventStore } from "@/store/events";
import { useHomeStore } from "@/store/home";
import { useNavSidebarStore } from "@/store/navSidebar";
import { PhoneRestart } from "./PhoneRestart";
import { sendClientNote } from "./reportClient";
import { usePhoneLayout, usePhoneViewport } from "./usePhoneLayout";
import "./phone.css";

/** Share of the window the drawer may take, so the scrim always has an edge to tap. */
const DRAWER_VIEWPORT_SHARE = 0.88;
/** The rail's width in the drawer (phone.css): 48 px tiles with 24 px glyphs, a finger's size. */
const PHONE_RAIL_WIDTH = 68;

/**
 * The shell's sidebar, as a drawer on a phone (hook in App.tsx, in place of the
 * sidebar and the seam beside it).
 *
 * Wider than a phone, it draws the sidebar and its resize seam as shipped. On a
 * phone the sidebar leaves the layout and slides over the stage: the caption's
 * sidebar button, which already folds and unfolds the list, opens and shuts it
 * (`useNavSidebarStore.collapsed` is the drawer's state), a tap on the scrim or
 * Escape shuts it, and so does going somewhere (another section, an agent's
 * chat). It starts shut, so the stage has the whole width. Back to a wide window,
 * the list is unfolded again rather than left folded by a phone-sized visit.
 */
export function PhoneSidebar({ width, collapsed, seam }: { width: number; collapsed: boolean; seam: ReactNode }) {
  const phone = usePhoneLayout();
  usePhoneViewport(phone);
  // One note per page load, once the layout has settled: what this device really measured.
  useEffect(() => {
    const timer = window.setTimeout(() => void sendClientNote(), 3000);
    return () => window.clearTimeout(timer);
  }, []);
  const active = useEventStore((s) => s.activeSection);
  const agentChatId = useHomeStore((s) => s.agentChatId);
  const setCollapsed = useNavSidebarStore((s) => s.setCollapsed);
  const wasPhone = useRef(false);

  useEffect(() => {
    if (phone) setCollapsed(true);
    else if (wasPhone.current) setCollapsed(false);
    wasPhone.current = phone;
  }, [phone, active, agentChatId, setCollapsed]);

  const open = phone && !collapsed;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCollapsed(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setCollapsed]);

  if (!phone) {
    return (
      <>
        <Sidebar width={width} collapsed={collapsed} />
        {seam}
      </>
    );
  }

  const listWidth = Math.min(SIDEBAR_DEFAULT_WIDTH, Math.floor(window.innerWidth * DRAWER_VIEWPORT_SHARE) - PHONE_RAIL_WIDTH);
  return (
    <>
      {open && (
        <div
          data-testid="phone-scrim"
          aria-hidden
          onClick={() => setCollapsed(true)}
          className="fixed inset-0 z-[90] bg-black/50"
        />
      )}
      <div
        data-testid="phone-drawer"
        data-open={open}
        aria-hidden={!open}
        className={cn(
          "fixed inset-y-0 left-0 z-[100] flex max-w-[88vw] flex-col overflow-hidden bg-background shadow-float",
          "transition-[transform,visibility] duration-200 motion-reduce:transition-none",
          open ? "translate-x-0" : "invisible -translate-x-full",
        )}
      >
        {/* The sidebar adds its own 52 px rail to this width; the drawer's rail is wider (phone.css). */}
        <div className="flex min-h-0 flex-1">
          <Sidebar width={listWidth + PHONE_RAIL_WIDTH - SIDEBAR_RAIL_WIDTH} collapsed={false} />
        </div>
        <PhoneRestart />
      </div>
    </>
  );
}
