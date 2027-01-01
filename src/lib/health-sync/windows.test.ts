import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays } from "../date";
import {
  HEALTH_BACKFILL_DAYS,
  HEALTH_MIN_AUTO_SYNC_INTERVAL_MS,
  HEALTH_REFETCH_DAYS,
} from "./constants";
import { computeFullHistoryWindow, computeHealthSyncWindow, isHealthAutoSyncDue } from "./windows";

// Local-calendar arithmetic must hold across DST: pin a zone with transitions on both edges.
const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/New_York";
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const local = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);

describe("computeHealthSyncWindow", () => {
  it("backfills 30 local days ending today on the first sync", () => {
    const window = computeHealthSyncWindow(
      { lastSyncAt: null, lastSyncStatus: "never" },
      local(2026, 12, 9),
    );
    expect(window).toEqual({ from: "2026-11-10", to: "2026-12-09" });
    expect(HEALTH_BACKFILL_DAYS).toBe(30);
  });

  it("re-fetches the last 7 days after a successful sync the same day", () => {
    const now = local(2026, 12, 9, 18);
    const window = computeHealthSyncWindow(
      { lastSyncAt: local(2026, 12, 9, 9).toISOString(), lastSyncStatus: "ok" },
      now,
    );
    expect(window).toEqual({ from: "2026-12-03", to: "2026-12-09" });
    expect(HEALTH_REFETCH_DAYS).toBe(7);
  });

  it("retries the full backfill after a failed attempt", () => {
    const window = computeHealthSyncWindow(
      { lastSyncAt: local(2026, 12, 9, 9).toISOString(), lastSyncStatus: "error" },
      local(2026, 12, 9, 18),
    );
    expect(window.from).toBe("2026-11-10");
  });

  it("widens the window after an offline gap, capped at the backfill", () => {
    const now = local(2026, 12, 9);
    expect(
      computeHealthSyncWindow(
        { lastSyncAt: local(2026, 12, 4).toISOString(), lastSyncStatus: "ok" },
        now,
      ),
    ).toEqual({ from: "2026-11-28", to: "2026-12-09" });
    expect(
      computeHealthSyncWindow(
        { lastSyncAt: local(2026, 9, 1).toISOString(), lastSyncStatus: "ok" },
        now,
      ).from,
    ).toBe("2026-11-10");
  });

  it("treats an unparsable or future lastSyncAt safely", () => {
    const now = local(2026, 12, 9);
    expect(
      computeHealthSyncWindow({ lastSyncAt: "not a date", lastSyncStatus: "ok" }, now).from,
    ).toBe("2026-11-10");
    expect(
      computeHealthSyncWindow(
        { lastSyncAt: local(2027, 1, 1).toISOString(), lastSyncStatus: "ok" },
        now,
      ),
    ).toEqual({ from: "2026-12-03", to: "2026-12-09" });
  });

  it("crosses month and year boundaries on local dates", () => {
    expect(
      computeHealthSyncWindow({ lastSyncAt: null, lastSyncStatus: "never" }, local(2027, 1, 5)),
    ).toEqual({ from: "2026-12-07", to: "2027-01-05" });
    expect(
      computeHealthSyncWindow(
        { lastSyncAt: local(2028, 3, 1, 8).toISOString(), lastSyncStatus: "ok" },
        local(2028, 3, 1, 20),
      ),
    ).toEqual({ from: "2028-02-24", to: "2028-03-01" }); // leap year
  });

  it("uses the local day, not the UTC day, late in the evening", () => {
    // 23:30 local on Dec 9 is already Dec 10 in UTC.
    const now = local(2026, 12, 9, 23, 30);
    expect(now.toISOString().slice(0, 10)).toBe("2026-12-10");
    expect(computeHealthSyncWindow({ lastSyncAt: null, lastSyncStatus: "never" }, now).to).toBe(
      "2026-12-09",
    );
  });

  it("keeps whole calendar days across both DST transitions", () => {
    // Spring forward 2026-03-08, fall back 2026-11-01 in America/New_York.
    const spring = computeHealthSyncWindow(
      { lastSyncAt: null, lastSyncStatus: "never" },
      local(2026, 3, 10, 0, 30),
    );
    expect(spring).toEqual({ from: "2026-02-09", to: "2026-03-10" });
    expect(addDays(spring.to, -(HEALTH_BACKFILL_DAYS - 1))).toBe(spring.from);
    const fall = computeHealthSyncWindow(
      { lastSyncAt: local(2026, 10, 30, 9).toISOString(), lastSyncStatus: "ok" },
      local(2026, 11, 2, 0, 5),
    );
    expect(fall).toEqual({ from: "2026-10-24", to: "2026-11-02" });
  });
});

describe("isHealthAutoSyncDue", () => {
  const now = local(2026, 12, 9, 12, 0);
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

  it("is due when never synced", () => {
    expect(isHealthAutoSyncDue({ lastSyncAt: null }, now)).toBe(true);
  });

  it("is throttled inside the interval and due at or after it", () => {
    expect(HEALTH_MIN_AUTO_SYNC_INTERVAL_MS).toBe(30 * 60_000);
    expect(isHealthAutoSyncDue({ lastSyncAt: at(29) }, now)).toBe(false);
    expect(isHealthAutoSyncDue({ lastSyncAt: at(30) }, now)).toBe(true);
  });

  it("is due on the first run of a new local day even inside the interval", () => {
    const justAfterMidnight = local(2026, 12, 10, 0, 5);
    expect(
      isHealthAutoSyncDue(
        { lastSyncAt: local(2026, 12, 9, 23, 50).toISOString() },
        justAfterMidnight,
      ),
    ).toBe(true);
  });

  it("is due when the stamp is in the future or unparsable", () => {
    expect(isHealthAutoSyncDue({ lastSyncAt: at(-60) }, now)).toBe(true);
    expect(isHealthAutoSyncDue({ lastSyncAt: "garbage" }, now)).toBe(true);
  });
});

describe("computeFullHistoryWindow", () => {
  const now = local(2026, 12, 9);
  const synced = { lastSyncAt: now.toISOString(), lastSyncStatus: "ok" as const };

  it("takes everything until a first import is stored, and again for a new connection", () => {
    const all = { from: "2000-01-01", to: "2026-12-09" };
    expect(computeFullHistoryWindow(synced, null, now)).toEqual(all);
    expect(
      computeFullHistoryWindow({ lastSyncAt: null, lastSyncStatus: "never" }, "2026-12-08", now),
    ).toEqual(all);
  });

  it("then starts six days before the newest stored day, however old or after a failure", () => {
    expect(computeFullHistoryWindow(synced, "2026-09-10", now).from).toBe("2026-09-04");
    expect(
      computeFullHistoryWindow({ ...synced, lastSyncStatus: "error" }, "2026-12-08", now).from,
    ).toBe("2026-12-02");
  });
});
