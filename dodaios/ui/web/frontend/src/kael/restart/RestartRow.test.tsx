import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { useI18nStore } from "@/i18n";
import { RestartRow } from "./RestartRow";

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

describe("RestartRow", () => {
  it("restarts the app on the second tap only", async () => {
    render(<RestartRow />);
    const button = screen.getByTestId("settings-restart");

    fireEvent.click(button);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(button.dataset.armed).toBe("true");

    fireEvent.click(button);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/settings/restart-app");
  });
});
