import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/layout/Sidebar", () => ({
  SIDEBAR_DEFAULT_WIDTH: 264,
  SIDEBAR_RAIL_WIDTH: 52,
  Sidebar: ({ width, collapsed }: { width: number; collapsed: boolean }) => (
    <aside data-testid="sidebar" data-width={width} data-collapsed={collapsed} />
  ),
}));

import { useEventStore } from "@/store/events";
import { useNavSidebarStore } from "@/store/navSidebar";
import { PhoneSidebar } from "./PhoneSidebar";

type Listener = () => void;
const listeners = new Set<Listener>();
let phoneWidth = false;

function setPhone(next: boolean) {
  phoneWidth = next;
  act(() => listeners.forEach((listener) => listener()));
}

beforeEach(() => {
  localStorage.clear();
  listeners.clear();
  phoneWidth = false;
  useNavSidebarStore.setState({ collapsed: false, narrow: false });
  useEventStore.setState({ activeSection: "chats" });
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return phoneWidth;
    },
    media: query,
    addEventListener: (_: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_: string, listener: Listener) => listeners.delete(listener),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const seam = <div data-testid="seam" />;

describe("PhoneSidebar", () => {
  it("draws the sidebar and its seam as shipped on a wide window", () => {
    render(<PhoneSidebar width={300} collapsed={false} seam={seam} />);
    expect(screen.getByTestId("sidebar").dataset.width).toBe("300");
    expect(screen.getByTestId("seam")).toBeTruthy();
    expect(screen.queryByTestId("phone-drawer")).toBeNull();
  });

  it("makes the sidebar a drawer that starts shut, with no seam", () => {
    phoneWidth = true;
    const view = render(<PhoneSidebar width={300} collapsed={false} seam={seam} />);
    expect(screen.queryByTestId("seam")).toBeNull();
    expect(useNavSidebarStore.getState().collapsed).toBe(true);
    view.rerender(<PhoneSidebar width={300} collapsed seam={seam} />);
    expect(screen.getByTestId("phone-drawer").dataset.open).toBe("false");
    expect(screen.queryByTestId("phone-scrim")).toBeNull();
  });

  it("opens from the caption's toggle, shuts on the scrim, Escape and navigation", () => {
    phoneWidth = true;
    const view = render(<PhoneSidebar width={300} collapsed={false} seam={seam} />);
    const rerender = () => view.rerender(<PhoneSidebar width={300} collapsed={useNavSidebarStore.getState().collapsed} seam={seam} />);

    act(() => useNavSidebarStore.getState().toggle());
    rerender();
    expect(screen.getByTestId("phone-drawer").dataset.open).toBe("true");
    // The drawer always shows the list, whatever width was dragged on a desktop.
    expect(screen.getByTestId("sidebar").dataset.collapsed).toBe("false");

    fireEvent.click(screen.getByTestId("phone-scrim"));
    rerender();
    expect(screen.getByTestId("phone-drawer").dataset.open).toBe("false");

    act(() => useNavSidebarStore.getState().toggle());
    rerender();
    fireEvent.keyDown(window, { key: "Escape" });
    rerender();
    expect(screen.getByTestId("phone-drawer").dataset.open).toBe("false");

    act(() => useNavSidebarStore.getState().toggle());
    rerender();
    act(() => useEventStore.setState({ activeSection: "memory" }));
    rerender();
    expect(screen.getByTestId("phone-drawer").dataset.open).toBe("false");
  });

  it("unfolds the list again when the window grows back", () => {
    phoneWidth = true;
    render(<PhoneSidebar width={300} collapsed={false} seam={seam} />);
    expect(useNavSidebarStore.getState().collapsed).toBe(true);
    setPhone(false);
    expect(useNavSidebarStore.getState().collapsed).toBe(false);
  });
});

describe("usePhoneViewport", () => {
  it("publishes the visible area for the shell and the caption, and clears it after", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { usePhoneViewport } = await import("./usePhoneLayout");
    const hook = renderHook(({ on }) => usePhoneViewport(on), { initialProps: { on: true } });
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--kael-vh")).toMatch(/^\d+px$/);
    expect(root.style.getPropertyValue("--kael-vtop")).toBe("0px");
    hook.rerender({ on: false });
    expect(root.style.getPropertyValue("--kael-vh")).toBe("");
  });
});
