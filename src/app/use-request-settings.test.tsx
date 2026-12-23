import { renderHook } from "@testing-library/react";
import { defaultAppSettings } from "../domain/daily-entry";
import type { AppSettings } from "../domain/types";
import { useRequestSettings } from "./use-request-settings";

const openrouter: AppSettings = { ...defaultAppSettings(), aiEnabled: true };

const setup = () =>
  renderHook((settings: AppSettings) => useRequestSettings(settings), {
    initialProps: openrouter,
  });

/** Switched to Claude, and memory turned off, while something was loading. */
const later: AppSettings = {
  ...openrouter,
  aiProvider: "claude",
  aiEnabled: false,
  aiMemoryEnabled: false,
};

describe("useRequestSettings", () => {
  it.each(["forRequest", "forLoad"] as const)(
    "%s keeps who was chosen and reads what may be sent when it leaves",
    (start) => {
      const { result, rerender } = setup();
      const current = result.current[start]();
      rerender(later);

      expect(current()).toMatchObject({
        aiProvider: "openrouter",
        aiEnabled: false,
        aiMemoryEnabled: false,
      });
    },
  );

  it("holds the choice of when a period was asked for until its automatic run takes it", () => {
    const { result, rerender } = setup();
    result.current.hold("2026-08-02");
    rerender(later);

    // A first pass that sends nothing leaves it for the next.
    expect(result.current.forLoad(true)().aiProvider).toBe("openrouter");
    expect(result.current.forLoad()().aiProvider).toBe("openrouter");
    // A later automatic run follows the new choice, as does another period.
    expect(result.current.forLoad()().aiProvider).toBe("claude");
    result.current.hold("2026-08-09");
    expect(result.current.forLoad()().aiProvider).toBe("claude");
  });

  it("does not reload for a switch or for bookkeeping", () => {
    const { result, rerender } = setup();
    const before = result.current.reloadKey;
    rerender({
      ...openrouter,
      aiProvider: "chatgpt",
      aiClaudeModel: "another",
      aiPulseFirstOpenAt: { "2026-08-02": "2026-08-02T08:00:00.000Z" },
    });

    expect(result.current.reloadKey).toBe(before);
  });
});
