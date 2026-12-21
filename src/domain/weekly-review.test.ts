import {
  applyDailyPomodoroStats,
  applyDailyTaskStats,
  createEmptyDailyEntry,
  updateMetric,
  updatePrinciple,
} from "./daily-entry";
import {
  applyWeeklyScoreExternalAxes,
  buildWeeklyReviewSummary,
  createEmptyWeeklyReview,
  dimancheNotesWeekStart,
  getDefaultWeeklyReviewWeekStart,
  hasScreenTimeData,
  localWeeklyScoreAxes,
  relocateDimancheNotesToNextWeek,
  updateWeeklyReviewChecklist,
  updateWeeklyReviewNote,
} from "./weekly-review";

describe("weekly review domain", () => {
  it("builds weekly aggregates from seven daily entries", () => {
    const weekDates = [
      "2026-03-29",
      "2026-03-30",
      "2026-03-31",
      "2026-04-01",
      "2026-04-02",
      "2026-04-03",
      "2026-04-04",
    ];

    const entries = weekDates.map((date, index) => {
      let entry = createEmptyDailyEntry(date);
      entry = updateMetric(entry, "qualiteSommeil", 70 + index);
      entry = updateMetric(entry, "tempsEcranTelephone", 100);
      entry = applyDailyPomodoroStats(entry, {
        date,
        completedFocusSessions: 4,
      });
      entry = applyDailyTaskStats(entry, {
        date,
        tasksAtStart: 5,
        tasksAdded: 4,
        tasksCompleted: 3,
        tasksRemaining: 2,
      });

      if (index % 2 === 0) {
        entry = updatePrinciple(entry, "respectTrc", true);
      }

      entry = updatePrinciple(entry, "priereDuMatin", true);
      entry = updatePrinciple(entry, "objectifsAtteints", true);
      return entry;
    });

    const summary = buildWeeklyReviewSummary("2026-03-29", entries);

    expect(summary.weekStartDate).toBe("2026-03-29");
    expect(summary.weekEndDate).toBe("2026-04-04");
    expect(summary.sleepAverage).toBe(73);
    expect(summary.trcDaysRespected).toBe(4);
    expect(summary.screenTimeTotalMinutes).toBe(700);
    expect(summary.pomodorisTotal).toBe(28);
    expect(summary.tasksAddedTotal).toBe(28);
    expect(summary.tasksCompletedTotal).toBe(21);
    expect(summary.tasksCompletionRate).toBeCloseTo(75);
    expect(summary.disciplineAverage).toBeGreaterThan(0);
    expect(summary.calorieAverage).toBe(0);
    expect(summary.physicalActivity).toBe(0);
    expect(summary.productivityPulse).toBeNull();
    expect(summary.rescueTimeGoalsScore).toBeNull();
    expect(summary.weeklyScore).toBeGreaterThan(0);
    expect(summary.days).toHaveLength(7);
  });

  it("prefers manual overrides already resolved inside the daily entry", () => {
    let entry = createEmptyDailyEntry("2026-03-29");
    entry = applyDailyPomodoroStats(entry, {
      date: "2026-03-29",
      completedFocusSessions: 4,
    });
    entry = applyDailyTaskStats(entry, {
      date: "2026-03-29",
      tasksAtStart: 2,
      tasksAdded: 3,
      tasksCompleted: 1,
      tasksRemaining: 4,
    });
    entry = updateMetric(entry, "pomodoris", 6);
    entry = updateMetric(entry, "tachesAjoutes", 5);
    entry = updateMetric(entry, "tachesRealises", 4);

    const summary = buildWeeklyReviewSummary("2026-03-29", [
      entry,
      createEmptyDailyEntry("2026-03-30"),
      createEmptyDailyEntry("2026-03-31"),
      createEmptyDailyEntry("2026-04-01"),
      createEmptyDailyEntry("2026-04-02"),
      createEmptyDailyEntry("2026-04-03"),
      createEmptyDailyEntry("2026-04-04"),
    ]);

    expect(summary.pomodorisTotal).toBe(6);
    expect(summary.tasksAddedTotal).toBe(5);
    expect(summary.tasksCompletedTotal).toBe(4);
  });

  it("returns zero-like aggregates when the week is empty", () => {
    const summary = buildWeeklyReviewSummary("2026-03-29", [
      createEmptyDailyEntry("2026-03-29"),
      createEmptyDailyEntry("2026-03-30"),
      createEmptyDailyEntry("2026-03-31"),
      createEmptyDailyEntry("2026-04-01"),
      createEmptyDailyEntry("2026-04-02"),
      createEmptyDailyEntry("2026-04-03"),
      createEmptyDailyEntry("2026-04-04"),
    ]);

    expect(summary.sleepAverage).toBe(0);
    expect(summary.trcDaysRespected).toBe(0);
    expect(summary.screenTimeTotalMinutes).toBe(0);
    expect(summary.pomodorisTotal).toBe(0);
    expect(summary.tasksAddedTotal).toBe(0);
    expect(summary.tasksCompletedTotal).toBe(0);
    expect(summary.weeklyScore).toBeGreaterThanOrEqual(0);
  });

  it("updates ritual notes and checklist entries immutably", () => {
    const review = createEmptyWeeklyReview("2026-03-29");
    const withNote = updateWeeklyReviewNote(review, "bilan", "Semaine dense.");
    const withCheck = updateWeeklyReviewChecklist(withNote, "dimanche", true);

    expect(review.notes.bilan).toBe("");
    expect(withNote.notes.bilan).toBe("Semaine dense.");
    expect(withCheck.ritualChecklist.dimanche).toBe(true);
  });

  it("includes calorie expenditure in weekly and daily summaries", () => {
    const weekDates = [
      "2026-03-29",
      "2026-03-30",
      "2026-03-31",
      "2026-04-01",
      "2026-04-02",
      "2026-04-03",
      "2026-04-04",
    ];

    const entries = weekDates.map((date, index) => {
      let entry = createEmptyDailyEntry(date);
      entry = updateMetric(entry, "depenseCalorique", 3800 + index * 100);
      return entry;
    });

    const summary = buildWeeklyReviewSummary("2026-03-29", entries);

    expect(summary.calorieAverage).toBeCloseTo(4100);
    expect(summary.physicalActivity).toBeCloseTo((4100 * 100) / 3800);
    expect(summary.days.every((day) => day.calorieExpenditure > 0)).toBe(true);
  });

  describe("screen time without data", () => {
    const week = [
      "2026-03-29",
      "2026-03-30",
      "2026-03-31",
      "2026-04-01",
      "2026-04-02",
      "2026-04-03",
      "2026-04-04",
    ];

    it("is not a perfect week: the axis is left out of the score", () => {
      const summary = buildWeeklyReviewSummary(
        "2026-03-29",
        week.map((date) => createEmptyDailyEntry(date)),
      );

      expect(summary.screenTimeDaysRecorded).toBe(0);
      expect(hasScreenTimeData(summary)).toBe(false);
      expect(summary.phoneScreenTime).toBe(0);
      expect(summary.weeklyScore).toBe(0);
    });

    it("keeps the axis once any day has a value, even a real zero", () => {
      const entries = week.map((date) => createEmptyDailyEntry(date));
      entries[0] = updateMetric(entries[0], "tempsEcranTelephone", 0);

      const summary = buildWeeklyReviewSummary("2026-03-29", entries);

      expect(summary.screenTimeDaysRecorded).toBe(1);
      expect(hasScreenTimeData(summary)).toBe(true);
      expect(summary.phoneScreenTime).toBe(200);
    });

    it("judges the recorded days at their own pace, not as a partial week", () => {
      // 100 min on 2 of 7 days: a full week at that pace is 350 min, well under the 840 allowance.
      const entries = week.map((date) => createEmptyDailyEntry(date));
      entries[0] = updateMetric(entries[0], "tempsEcranTelephone", 100);
      entries[1] = updateMetric(entries[1], "tempsEcranTelephone", 100);
      const partial = buildWeeklyReviewSummary("2026-03-29", entries);

      // Same pace on all 7 days gives the same axis value.
      const full = buildWeeklyReviewSummary(
        "2026-03-29",
        week.map((date) => updateMetric(createEmptyDailyEntry(date), "tempsEcranTelephone", 100)),
      );

      expect(partial.screenTimeTotalMinutes).toBe(200);
      expect(partial.phoneScreenTime).toBeCloseTo(full.phoneScreenTime);
    });

    it("treats an older summary without the field as having data", () => {
      const summary = buildWeeklyReviewSummary(
        "2026-03-29",
        week.map((date) => createEmptyDailyEntry(date)),
      );
      const legacy = { ...summary, screenTimeDaysRecorded: undefined };

      expect(hasScreenTimeData(legacy)).toBe(true);
      expect(localWeeklyScoreAxes(legacy)).toHaveLength(7);
    });
  });

  it("recomputes weekly score with RescueTime axes when provided", () => {
    const summary = buildWeeklyReviewSummary("2026-03-29", [
      createEmptyDailyEntry("2026-03-29"),
      createEmptyDailyEntry("2026-03-30"),
      createEmptyDailyEntry("2026-03-31"),
      createEmptyDailyEntry("2026-04-01"),
      createEmptyDailyEntry("2026-04-02"),
      createEmptyDailyEntry("2026-04-03"),
      createEmptyDailyEntry("2026-04-04"),
    ]);

    const localAxes = localWeeklyScoreAxes(summary);
    const withBoth = applyWeeklyScoreExternalAxes(summary, {
      rescueTimeGoalsScore: 0.5,
      productivityPulse: 80,
    });
    const withGoalsOnly = applyWeeklyScoreExternalAxes(summary, {
      rescueTimeGoalsScore: 0.5,
      productivityPulse: null,
    });
    const withPulseOnly = applyWeeklyScoreExternalAxes(summary, {
      rescueTimeGoalsScore: null,
      productivityPulse: 80,
    });
    const withGoalsZero = applyWeeklyScoreExternalAxes(summary, {
      rescueTimeGoalsScore: 0,
      productivityPulse: null,
    });

    // An empty week has no screen-time data, so that axis is left out instead of scoring perfectly.
    expect(localAxes).toHaveLength(6);
    expect(withBoth.weeklyScore).toBeCloseTo(
      (localAxes.reduce((sum, value) => sum + value, 0) + 0.5 + 0.8) / (localAxes.length + 2),
    );
    expect(withGoalsOnly.weeklyScore).toBeCloseTo(
      (localAxes.reduce((sum, value) => sum + value, 0) + 0.5) / (localAxes.length + 1),
    );
    expect(withPulseOnly.weeklyScore).toBeCloseTo(
      (localAxes.reduce((sum, value) => sum + value, 0) + 0.8) / (localAxes.length + 1),
    );
    expect(withGoalsZero.weeklyScore).toBeCloseTo(
      (localAxes.reduce((sum, value) => sum + value, 0) + 0) / (localAxes.length + 1),
    );
    expect(withBoth.rescueTimeGoalsScore).toBe(0.5);
    expect(withBoth.productivityPulse).toBe(80);
  });

  it("ignores RescueTime fields already on summary when computing local axes", () => {
    const summary = applyWeeklyScoreExternalAxes(
      buildWeeklyReviewSummary("2026-03-29", [
        createEmptyDailyEntry("2026-03-29"),
        createEmptyDailyEntry("2026-03-30"),
        createEmptyDailyEntry("2026-03-31"),
        createEmptyDailyEntry("2026-04-01"),
        createEmptyDailyEntry("2026-04-02"),
        createEmptyDailyEntry("2026-04-03"),
        createEmptyDailyEntry("2026-04-04"),
      ]),
      {
        rescueTimeGoalsScore: 1,
        productivityPulse: 100,
      },
    );

    const reapplied = applyWeeklyScoreExternalAxes(summary, {
      rescueTimeGoalsScore: null,
      productivityPulse: null,
    });

    expect(reapplied.rescueTimeGoalsScore).toBeNull();
    expect(reapplied.productivityPulse).toBeNull();
    expect(reapplied.weeklyScore).toBeLessThan(summary.weeklyScore);
    expect(localWeeklyScoreAxes(summary)).toEqual(localWeeklyScoreAxes(reapplied));
  });

  it("defaults the weekly review to the previous Sunday-start week on Sunday", () => {
    expect(getDefaultWeeklyReviewWeekStart("2026-09-20")).toBe("2026-09-13");
    expect(getDefaultWeeklyReviewWeekStart("2026-09-21")).toBe("2026-09-20");
    expect(getDefaultWeeklyReviewWeekStart("2026-09-26")).toBe("2026-09-20");
  });

  it("stores Dimanche notes on the following week when the displayed week is past", () => {
    expect(dimancheNotesWeekStart("2026-08-02", "2026-09-14")).toBe("2026-08-09");
    expect(dimancheNotesWeekStart("2026-09-13", "2026-09-14")).toBe("2026-09-13");
    expect(dimancheNotesWeekStart("2026-09-20", "2026-09-14")).toBe("2026-09-20");
  });

  it("moves Dimanche notes onto the next week when that week is empty", () => {
    const source = updateWeeklyReviewNote(
      createEmptyWeeklyReview("2026-08-02"),
      "dimanche",
      "Porter le calme",
    );

    const changed = relocateDimancheNotesToNextWeek([source]);
    const byWeek = new Map(changed.map((review) => [review.weekStartDate, review.notes.dimanche]));

    expect(byWeek.get("2026-08-02")).toBe("");
    expect(byWeek.get("2026-08-09")).toBe("Porter le calme");
  });

  it("freezes a collision chain instead of shifting the later note forward", () => {
    const source = updateWeeklyReviewNote(
      createEmptyWeeklyReview("2026-08-02"),
      "dimanche",
      "Laisser en place",
    );
    const occupied = updateWeeklyReviewNote(
      createEmptyWeeklyReview("2026-08-09"),
      "dimanche",
      "Deja pose",
    );

    const changed = relocateDimancheNotesToNextWeek([source, occupied]);

    expect(changed).toEqual([]);
    expect(source.notes.dimanche).toBe("Laisser en place");
    expect(occupied.notes.dimanche).toBe("Deja pose");
  });

  it("still moves an isolated Dimanche note that is not part of a collision chain", () => {
    const frozenSource = updateWeeklyReviewNote(
      createEmptyWeeklyReview("2026-08-02"),
      "dimanche",
      "Laisser A",
    );
    const frozenNext = updateWeeklyReviewNote(
      createEmptyWeeklyReview("2026-08-09"),
      "dimanche",
      "Laisser B",
    );
    const isolated = updateWeeklyReviewNote(
      createEmptyWeeklyReview("2026-08-23"),
      "dimanche",
      "Deplacer",
    );

    const changed = relocateDimancheNotesToNextWeek([frozenSource, frozenNext, isolated]);
    const byWeek = new Map(changed.map((review) => [review.weekStartDate, review.notes.dimanche]));

    expect(byWeek.has("2026-08-02")).toBe(false);
    expect(byWeek.has("2026-08-09")).toBe(false);
    expect(byWeek.get("2026-08-23")).toBe("");
    expect(byWeek.get("2026-08-30")).toBe("Deplacer");
  });
});
