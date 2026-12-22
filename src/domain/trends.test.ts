import { createEmptyDailyEntry, updateMetric } from "./daily-entry";
import { buildTrends, TREND_WEEKS, trendsStartDate } from "./trends";

describe("trends", () => {
  it("covers eight Sunday weeks ending with the given one", () => {
    expect(trendsStartDate("2026-12-23")).toBe("2026-11-01");
  });

  it("averages sleep, sums focus and leaves empty weeks as gaps", () => {
    const day = (date: string, sleep: number, focus: number) =>
      updateMetric(
        updateMetric(createEmptyDailyEntry(date), "qualiteSommeil", sleep),
        "pomodoris",
        focus,
      );

    const trends = buildTrends([day("2026-12-20", 70, 3), day("2026-12-21", 90, 4)], "2026-12-23");

    expect(trends.sleep).toHaveLength(TREND_WEEKS);
    expect(trends.sleep.at(-1)?.value).toBe(80);
    expect(trends.focus.at(-1)?.value).toBe(7);
    expect(trends.sleep[0].value).toBeNull();
    expect(trends.discipline.at(-1)?.value).toBeNull();
  });
});
