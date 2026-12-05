import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { useI18nStore } from "@/i18n";
import { PhoneRestart } from "./PhoneRestart";

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

beforeEach(() => {
  useI18nStore.getState().setUi("en", { push: false });
  fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(new Response("{}", { status: 200 })),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PhoneRestart", () => {
  it("asks for a second tap before restarting", async () => {
    render(<PhoneRestart />);
    const button = screen.getByTestId("phone-restart");

    fireEvent.click(button);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(button.dataset.armed).toBe("true");

    fireEvent.click(button);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/settings/restart-app");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
  });

  it("arms the override instead of killing running missions", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: { missions: [{ id: "m1" }] } }), { status: 409 }),
    );
    render(<PhoneRestart />);
    const button = screen.getByTestId("phone-restart");

    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button.dataset.armed).toBe("true"));

    fireEvent.click(button);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toBe("/api/settings/restart-app?force=true");
  });
});
