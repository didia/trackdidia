import { createEmptyDailyEntry, defaultAppSettings } from "../../domain/daily-entry";
import { loadHealthDays, withHealthSuggestions } from "./health-days";

describe("health day loading", () => {
  const failing = {
    listHealthDailyRecords: async () => {
      throw new Error("table illisible");
    },
    getHealthMergePreferences: async () => defaultAppSettings().healthMergePreferences,
  };

  it("never rejects: a failed read only means no suggestions", async () => {
    const entry = createEmptyDailyEntry("2026-12-09");
    await expect(loadHealthDays(failing, [entry.date])).resolves.toEqual(new Map());
    await expect(withHealthSuggestions(failing, [entry])).resolves.toEqual([entry]);
  });

  it("asks for the span of the dates, and for nothing when there are none", async () => {
    const ranges: unknown[] = [];
    const reader = {
      ...failing,
      listHealthDailyRecords: async (range: { from: string; to: string }) => {
        ranges.push(range);
        return [];
      },
    };
    await loadHealthDays(reader, []);
    await loadHealthDays(reader, ["2026-12-09", "2026-12-01", "2026-12-05"]);
    expect(ranges).toEqual([{ from: "2026-12-01", to: "2026-12-09" }]);
  });
});
