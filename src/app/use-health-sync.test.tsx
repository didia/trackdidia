import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeConnectedRepository,
  makeFakeProviders,
  makeRecord,
} from "../lib/health-sync/test-helpers";
import {
  HEALTH_SYNC_STARTUP_DELAY_MS,
  useHealthSync,
  type HealthSyncController,
  type UseHealthSyncOptions,
} from "./use-health-sync";
import type { AppRepository } from "../lib/storage/repository";

type Props = { repository: AppRepository | null } & UseHealthSyncOptions;

let latest: HealthSyncController;

const Harness = ({ repository, ...options }: Props) => {
  latest = useHealthSync(repository, options);
  return null;
};

const baseProps = (
  repository: AppRepository | null,
  providers: ReturnType<typeof makeFakeProviders>["providers"],
): Props => ({
  repository,
  providers,
  browserPreview: false,
  allowStart: true,
  enabled: true,
  calendarDay: "2026-12-09",
});

const fire = (target: Window | Document, type: string) => {
  act(() => {
    target.dispatchEvent(new Event(type));
  });
};

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe("useHealthSync", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date(2026, 11, 9, 12, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("syncs once shortly after startup settles, not before", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura, google } = makeFakeProviders();
    render(<Harness {...baseProps(repository, providers)} />);

    await advance(HEALTH_SYNC_STARTUP_DELAY_MS - 1);
    expect(oura.fetches).toHaveLength(0);
    await advance(1);
    expect(oura.fetches).toHaveLength(1);
    expect(google.fetches).toHaveLength(1);
    expect(latest.state.status).toBe("idle");
    expect(latest.state.lastRun?.results.map((r) => r.status)).toEqual([
      "synced",
      "synced",
      "skipped",
    ]);
    expect(latest.revision).toBe(1);
  });

  it("does nothing until startup has settled (allowStart false) and starts when it does", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    const props = baseProps(repository, providers);
    const view = render(<Harness {...props} allowStart={false} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS * 3);
    fire(window, "focus");
    await advance(10);
    expect(oura.fetches).toHaveLength(0);

    view.rerender(<Harness {...props} allowStart={true} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
    expect(oura.fetches).toHaveLength(1);
  });

  it.each([
    ["browser preview", { browserPreview: true }],
    ["startup fallback (allowStart false)", { allowStart: false }],
    ["work profile", { enabled: false }],
    ["no repository", { repository: null }],
  ] as const)("is a complete no-op in %s", async (_label, override) => {
    const repository = await makeConnectedRepository();
    const { providers, oura, google } = makeFakeProviders();
    render(<Harness {...{ ...baseProps(repository, providers), ...override }} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS * 2);
    fire(window, "focus");
    fire(document, "visibilitychange");
    await advance(24 * 60 * 60 * 1000);
    expect(oura.fetches).toHaveLength(0);
    expect(google.fetches).toHaveLength(0);
    await expect(latest.trigger()).resolves.toBeNull();
    expect(latest.state).toEqual({ status: "idle", lastRun: null });
  });

  it("syncs on focus and visibility but throttles by the 30-minute minimum interval", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    render(<Harness {...baseProps(repository, providers)} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
    expect(oura.fetches).toHaveLength(1);

    const firstRun = latest.state.lastRun;
    await advance(10 * 60_000);
    fire(window, "focus");
    await advance(10);
    expect(oura.fetches).toHaveLength(1);
    // A fully throttled automatic pass leaves the visible state untouched.
    expect(latest.state.lastRun).toBe(firstRun);

    await advance(25 * 60_000);
    fire(window, "focus");
    await advance(10);
    expect(oura.fetches).toHaveLength(2);

    await advance(31 * 60_000);
    fire(document, "visibilitychange");
    await advance(10);
    expect(oura.fetches).toHaveLength(3);
  });

  it("ignores a visibilitychange to hidden", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    render(<Harness {...baseProps(repository, providers)} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
    await advance(45 * 60_000);
    const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fire(document, "visibilitychange");
    await advance(10);
    spy.mockRestore();
    expect(oura.fetches).toHaveLength(1);
  });

  it("syncs at the local-day boundary even inside the minimum interval", async () => {
    vi.setSystemTime(new Date(2026, 11, 9, 23, 50, 0));
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    render(<Harness {...baseProps(repository, providers)} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
    expect(oura.fetches).toHaveLength(1);

    await advance(10 * 60_000 + 2_000); // just past local midnight
    expect(oura.fetches).toHaveLength(2);
    expect(oura.fetches[1].to).toBe("2026-12-10");
  });

  it("syncs when the reconciled calendar day changes", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    const props = baseProps(repository, providers);
    const view = render(<Harness {...props} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
    expect(oura.fetches).toHaveLength(1);

    // Same-day republish: throttled (nothing new).
    view.rerender(<Harness {...props} calendarDay="2026-12-09" />);
    await advance(10);
    expect(oura.fetches).toHaveLength(1);

    vi.setSystemTime(new Date(2026, 11, 10, 0, 1, 0));
    view.rerender(<Harness {...props} calendarDay="2026-12-10" />);
    await advance(10);
    expect(oura.fetches).toHaveLength(2);
  });

  it("never throws into the UI: provider errors land in the summary and the connection row", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    oura.fetchImpl = async () => {
      throw new Error("network");
    };
    render(<Harness {...baseProps(repository, providers)} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
    expect(latest.state.lastRun?.results[0]).toMatchObject({ status: "failed" });
    expect((await repository.getHealthConnection("oura")).lastSyncStatus).toBe("error");
  });

  it("manual trigger is forced by default, shows running, and only bumps revision on change", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    let release: () => void = () => undefined;
    oura.fetchImpl = async (range) => {
      if (oura.fetches.length === 2) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { records: [makeRecord("oura", range.to)] };
    };
    render(<Harness {...baseProps(repository, providers)} />);
    await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
    expect(latest.revision).toBe(1);

    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = latest.trigger({ sources: ["oura"] });
    });
    await advance(0);
    expect(latest.state.status).toBe("running");
    expect(oura.fetches).toHaveLength(2); // forced: not throttled
    await act(async () => {
      release();
      await pending;
    });
    expect(latest.state.status).toBe("idle");
    expect(latest.state.lastRun?.forced).toBe(true);
    expect(latest.revision).toBe(1); // identical data: no reload signal
  });

  it("notifyDataChanged bumps the revision", async () => {
    const repository = await makeConnectedRepository();
    const { providers } = makeFakeProviders();
    render(<Harness {...baseProps(repository, providers)} />);
    act(() => latest.notifyDataChanged());
    expect(latest.revision).toBe(1);
  });

  it("cancels its timers and listeners on unmount", async () => {
    const repository = await makeConnectedRepository();
    const { providers, oura } = makeFakeProviders();
    const view = render(<Harness {...baseProps(repository, providers)} />);
    view.unmount();
    fire(window, "focus");
    await advance(24 * 60 * 60 * 1000);
    expect(oura.fetches).toHaveLength(0);
  });
});

describe("useHealthSync running status", () => {
  it("stays running when an automatic run finishes while a manual one is queued", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const repository = await makeConnectedRepository();
      const { providers, oura } = makeFakeProviders();
      const release: Array<() => void> = [];
      oura.fetchImpl = () =>
        new Promise((resolve) => {
          release.push(() => resolve({ records: [] }));
        });
      render(<Harness {...baseProps(repository, providers)} />);
      await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
      expect(release).toHaveLength(1);

      let manual!: Promise<unknown>;
      act(() => {
        manual = latest.trigger();
      });
      await act(async () => {
        release[0]();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(release).toHaveLength(2);
      expect(latest.state.status).toBe("running");

      await act(async () => {
        release[1]();
        await manual;
      });
      expect(latest.state.status).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useHealthSync revision", () => {
  it("bumps after a rolled-back write so mounted views drop uncommitted values", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const repository = await makeConnectedRepository();
      vi.spyOn(repository, "upsertHealthDailyRecords").mockRejectedValue(new Error("rollback"));
      const { providers } = makeFakeProviders();
      render(<Harness {...baseProps(repository, providers)} />);
      await advance(HEALTH_SYNC_STARTUP_DELAY_MS);
      expect(latest.state.lastRun?.changed).toBe(false);
      expect(latest.revision).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
