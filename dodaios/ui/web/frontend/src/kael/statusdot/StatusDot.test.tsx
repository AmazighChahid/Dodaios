import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { StatusDot } from "./StatusDot";

afterEach(cleanup);

describe("StatusDot", () => {
  it("is orange while working and green when finished and unread, with the caller's attributes", () => {
    render(
      <>
        <StatusDot kind="working" role="img" aria-label="Working" data-testid="a" />
        <StatusDot kind="unseen" role="img" aria-label="New" data-testid="b" />
      </>,
    );
    expect(screen.getByTestId("a").className).toContain("--kael-working");
    expect(screen.getByTestId("a").getAttribute("aria-label")).toBe("Working");
    expect(screen.getByTestId("b").className).toContain("--kael-unread");
  });
});
