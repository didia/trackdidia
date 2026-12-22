import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENING_SYNC_LIMIT_MS, isEveningRunStart, settleWithin } from "./before-evening";

describe("settleWithin", () => {
  afterEach(() => vi.useRealTimers());

  it("gives up after ten seconds on a sync that does not answer", async () => {
    vi.useFakeTimers();
    let settled = false;
    void settleWithin(new Promise(() => undefined)).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(EVENING_SYNC_LIMIT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });

  it("continues at once when the sync ends or fails", async () => {
    await expect(settleWithin(Promise.resolve("done"))).resolves.toBeUndefined();
    await expect(settleWithin(Promise.reject(new Error("offline")))).resolves.toBeUndefined();
  });
});

describe("isEveningRunStart", () => {
  it("matches only the opening of an evening run", () => {
    const call = (name: string, kind: string) => ({ name, arguments: { kind } });
    expect(isEveningRunStart("tools/call", call("start_run", "evening"))).toBe(true);
    expect(isEveningRunStart("tools/call", call("start_run", "morning"))).toBe(false);
    expect(isEveningRunStart("tools/call", call("finish_run", "evening"))).toBe(false);
    expect(isEveningRunStart("tools/list", undefined)).toBe(false);
  });
});
