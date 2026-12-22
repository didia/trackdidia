import { createEmptyDailyEntry, updateMetric, updateNote } from "./daily-entry";
import { applyDailyEntryPatch, diffDailyEntry, diffWeeklyReview } from "./field-patch";
import { createEmptyWeeklyReview, updateWeeklyReviewNote } from "./weekly-review";

describe("field patches", () => {
  it("is empty when nothing changed", () => {
    const entry = createEmptyDailyEntry("2026-10-03");
    expect(diffDailyEntry(entry, { ...entry, updatedAt: "later" })).toEqual({});
  });

  it("holds only the changed note and metric", () => {
    const base = createEmptyDailyEntry("2026-10-03");
    const next = updateMetric(updateNote(base, "morningIntention", "Focus"), "pushups", 12);
    expect(diffDailyEntry(base, next)).toEqual({
      morningIntention: "Focus",
      metrics: { pushups: 12 },
    });
  });

  it("clears a metric and leaves the others of the target alone", () => {
    const base = updateMetric(createEmptyDailyEntry("2026-10-03"), "pushups", 12);
    const next = updateMetric(base, "pushups", null);
    const other = updateMetric(base, "qualiteSommeil", 70);
    expect(applyDailyEntryPatch(other, diffDailyEntry(base, next)).metrics).toMatchObject({
      pushups: null,
      qualiteSommeil: 70,
    });
  });

  it("holds only the changed review section", () => {
    const base = createEmptyWeeklyReview("2026-09-27");
    expect(diffWeeklyReview(base, updateWeeklyReviewNote(base, "bilan", "Good"))).toEqual({
      notes: { bilan: "Good" },
    });
  });
});
