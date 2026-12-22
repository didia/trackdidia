import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStartupReport } from "./use-startup-report";

const shell = vi.hoisted(() => ({ report: vi.fn(async () => undefined) }));
vi.mock("../lib/desktop-shell", () => ({ reportStartup: shell.report }));

describe("useStartupReport", () => {
  beforeEach(() => shell.report.mockClear());

  it("stays silent while loading, then says startup went well", () => {
    const { rerender } = renderHook(useStartupReport, {
      initialProps: { needsAttention: false, ready: false },
    });
    expect(shell.report).not.toHaveBeenCalled();
    rerender({ needsAttention: false, ready: true });
    expect(shell.report).toHaveBeenCalledWith(false);
  });

  it("asks for the window on the fallback or the profile choice, even while loading", () => {
    renderHook(useStartupReport, { initialProps: { needsAttention: true, ready: false } });
    expect(shell.report).toHaveBeenCalledWith(true);
  });
});
