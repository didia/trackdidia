// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildDaySlots } from "./slots";
import {
  formatZonedTime,
  getZonedDayRange,
  isValidTimeZone,
  resolveWallTime,
  toZonedDate,
} from "./timezone";
import { row, TEST_ZONE } from "./test-fixtures";

const iso = (ms: number) => new Date(ms).toISOString();

describe("account time zone", () => {
  it("reads wall time in the zone, whatever the machine zone is", () => {
    expect(iso(resolveWallTime("2026-12-08T09:00:00", TEST_ZONE).earlier)).toBe(
      "2026-12-08T14:00:00.000Z",
    );
    expect(iso(resolveWallTime("2026-07-08T09:00:00", TEST_ZONE).earlier)).toBe(
      "2026-07-08T13:00:00.000Z",
    );
    expect(iso(resolveWallTime("2026-12-08T09:00:00", "Europe/Paris").earlier)).toBe(
      "2026-12-08T08:00:00.000Z",
    );
    expect(toZonedDate("2026-12-09T02:00:00.000Z", TEST_ZONE)).toBe("2026-12-08");
    expect(formatZonedTime("2026-12-09T02:00:00.000Z", TEST_ZONE)).toBe("21:00");
  });

  it("shifts a skipped spring-forward time forward and makes a 23-hour day", () => {
    const skipped = resolveWallTime("2026-03-08T02:30:00", TEST_ZONE);
    expect(skipped.later).toBeNull();
    expect(iso(skipped.earlier)).toBe("2026-03-08T07:30:00.000Z");
    expect(formatZonedTime(skipped.earlier, TEST_ZONE)).toBe("03:30");
    const { startMs, endMs } = getZonedDayRange("2026-03-08", TEST_ZONE);
    expect((endMs - startMs) / 3_600_000).toBe(23);
    expect(buildDaySlots([], "2026-03-08", TEST_ZONE)).toHaveLength(276);
  });

  it("takes the earlier offset for a repeated fall-back time and makes a 25-hour day", () => {
    const repeated = resolveWallTime("2026-11-01T01:30:00", TEST_ZONE);
    expect(iso(repeated.earlier)).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(repeated.later as number)).toBe("2026-11-01T06:30:00.000Z");
    const { startMs, endMs } = getZonedDayRange("2026-11-01", TEST_ZONE);
    expect((endMs - startMs) / 3_600_000).toBe(25);
    expect(buildDaySlots([], "2026-11-01", TEST_ZONE)).toHaveLength(300);
  });

  it("puts what exceeds one slot of a repeated hour in the second pass", () => {
    const date = "2026-11-01";
    const slots = buildDaySlots(
      [
        row("01:30", "linear.app", "No Details", { date, seconds: 280 }),
        row("01:30", "Terminal", "No Details", { date, seconds: 200 }),
        row("01:40", "Terminal", "No Details", { date, seconds: 250 }),
      ],
      date,
      TEST_ZONE,
    );
    const filled = slots
      .filter((slot) => slot.seconds > 0)
      .map((slot) => [iso(slot.startMs), slot.seconds]);
    expect(filled).toEqual([
      ["2026-11-01T05:30:00.000Z", 300],
      ["2026-11-01T05:40:00.000Z", 250],
      ["2026-11-01T06:30:00.000Z", 180],
    ]);
  });

  it("rejects unknown zones", () => {
    expect(isValidTimeZone(TEST_ZONE)).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});
