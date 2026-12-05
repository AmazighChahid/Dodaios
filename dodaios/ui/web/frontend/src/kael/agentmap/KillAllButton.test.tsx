import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useI18nStore } from "@/i18n";
import { KillAllButton } from "./KillAllButton";

function renderButton() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <KillAllButton />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useI18nStore.getState().setUi("en", { push: false });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("KillAllButton", () => {
  it("asks for a second click before killing, then reports the count", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, counts: { chat_turns: 1, hosted_clis: 2 }, errors: {} }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderButton();
    const button = screen.getByTestId("kael-kill-all");

    fireEvent.click(button);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(button.textContent).toContain("Kill all?");

    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toContain("3 ended"));
    expect(fetchMock).toHaveBeenCalledWith("/api/missions/kael/kill-all", { method: "POST" });
  });

  it("says so when the server reports a failed step", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, counts: {}, errors: { missions: "boom" } }), { status: 200 }),
    ));
    renderButton();
    const button = screen.getByTestId("kael-kill-all");
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toContain("Kill failed"));
  });
});
