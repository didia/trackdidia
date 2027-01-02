import { describe, expect, it } from "vitest";
import {
  adherenceOf,
  buildAims,
  buildCommitmentPeriod,
  commitmentStatus,
  commitmentsReading,
  consecutiveMisses,
  coverageOf,
  isProvisional,
  measuredHours,
  nextOpportunity,
  normalizeYearPlan,
  savedMinutes,
  summarizeBudget,
  tally,
  weekDates,
  yearPlanFor,
} from "./commitments";
import { createEmptyDailyEntry, updatePrinciple } from "./daily-entry";
import type { TimeEntry } from "./time-allocation/types";
import type { DailyEntry, PrincipleAnswer, PrincipleKey, YearPlan } from "./types";

const keys: PrincipleKey[] = [
  "custom_first",
  "custom_move",
  "custom_food",
  "custom_work",
  "custom_present",
  "priereDuSoir",
  "custom_tomorrow",
];
const plan: YearPlan = normalizeYearPlan({
  adherenceTargets: [70, 75, 80, 85],
  aims: [{ key: "priereDuSoir", months: [3, 5, 6, 7] }],
  commitments: keys.map((key) => ({
    id: key,
    label: key,
    dueTime: key === "priereDuSoir" ? "21:00" : "",
    keys: key === "priereDuSoir" ? [key, "custom_family"] : [key],
  })),
});
const plans = { "2027": plan };
const evening = plan.commitments[5];
const answer = (date: string, answers: Partial<Record<PrincipleKey, PrincipleAnswer>>) =>
  Object.entries(answers).reduce<DailyEntry>(
    (entry, [key, value]) => updatePrinciple(entry, key as PrincipleKey, value as PrincipleAnswer),
    createEmptyDailyEntry(date),
  );
const after = { date: "2028-01-01", time: "12:00" };
const day = (entry: DailyEntry, now = after) =>
  tally(plan.commitments.map((item) => commitmentStatus(item, entry, entry.date, now)));

describe("one day", () => {
  it("six done and one missed: 86 % adherence, 100 % coverage", () => {
    const counts = day(
      answer("2027-01-04", {
        ...Object.fromEntries(keys.map((key) => [key, true])),
        custom_family: true,
        custom_food: false,
      }),
    );
    expect(Math.round((adherenceOf(counts) ?? 0) * 100)).toBe(86);
    expect(coverageOf(counts)).toBe(1);
    expect(isProvisional(counts)).toBe(false);
  });

  it("three done and four unlogged: 100 % adherence, provisional, 43 % coverage", () => {
    const counts = day(
      answer("2027-01-04", { custom_first: true, custom_move: true, custom_work: true }),
    );
    expect(adherenceOf(counts)).toBe(1);
    expect(Math.round((coverageOf(counts) ?? 0) * 100)).toBe(43);
    expect(isProvisional(counts)).toBe(true);
  });

  it("no entry: no score and no invented miss", () => {
    const counts = day(createEmptyDailyEntry("2027-01-04"));
    expect(adherenceOf(counts)).toBeNull();
    expect(counts.missed).toBe(0);
  });

  it("family away, personal prayer done: the evening is met", () => {
    const status = (answers: Partial<Record<PrincipleKey, PrincipleAnswer>>) =>
      commitmentStatus(evening, answer("2027-01-04", answers), "2027-01-04", after);
    expect(status({ priereDuSoir: true, custom_family: "not_applicable" })).toBe("done");
    expect(status({ priereDuSoir: true })).toBe("unlogged");
    expect(status({ priereDuSoir: true, custom_family: false })).toBe("missed");
    expect(status({ priereDuSoir: "not_applicable", custom_family: "not_applicable" })).toBe(
      "not_applicable",
    );
  });

  it("leaves what does not apply out of both figures", () => {
    const counts = day(answer("2027-01-04", { custom_first: true, custom_move: "not_applicable" }));
    expect(counts.not_applicable).toBe(1);
    expect(coverageOf(counts)).toBeCloseTo(1 / 6);
  });

  it("is a gap only once due: at its hour, or when the day is over", () => {
    const entry = createEmptyDailyEntry("2027-01-04");
    const at = (date: string, time: string) =>
      commitmentStatus(evening, entry, entry.date, { date, time });
    expect(at("2027-01-04", "20:59")).toBe("upcoming");
    expect(at("2027-01-04", "21:00")).toBe("unlogged");
    expect(commitmentStatus(plan.commitments[0], entry, entry.date, after)).toBe("unlogged");
    expect(
      coverageOf(
        day(answer("2027-01-04", { custom_first: true }), {
          date: "2027-01-04",
          time: "08:00",
        }),
      ),
    ).toBe(1);
  });

  it("any: one of several is enough, and only all of them missed is a miss", () => {
    const any = { ...evening, rule: "any" as const };
    const status = (answers: Partial<Record<PrincipleKey, PrincipleAnswer>>) =>
      commitmentStatus(any, answer("2027-01-04", answers), "2027-01-04", after);
    expect(status({ priereDuSoir: true })).toBe("done");
    expect(status({ priereDuSoir: false })).toBe("unlogged");
    expect(status({ priereDuSoir: false, custom_family: false })).toBe("missed");
  });
});

describe("a period", () => {
  it("counts January 1 and December 31 once, in their own month, and nothing before the plan", () => {
    const entries = ["2026-12-31", "2027-01-01", "2027-12-31"].map((date) =>
      answer(date, { custom_first: true }),
    );
    const done = (dates: string[]) =>
      buildCommitmentPeriod(plans, entries, dates, after).total.done;
    expect(done(weekDates("2026-12-27"))).toBe(1);
    expect(done(["2026-12-31"])).toBe(0);
    expect(done(["2027-01-01"])).toBe(1);
    expect(done(["2027-12-31"])).toBe(1);
  });

  it("totals decisions instead of averaging days", () => {
    const entries = [
      answer("2027-01-04", { custom_first: false }),
      answer("2027-01-05", { custom_first: true, custom_move: true, custom_food: true }),
    ];
    const { total } = buildCommitmentPeriod(plans, entries, ["2027-01-04", "2027-01-05"], after);
    expect(adherenceOf(total)).toBe(0.75);
  });

  it("names the least kept habit and counts returns after a miss", () => {
    const marks = [false, true, false, null, false, true];
    const entries = marks.map((mark, index) =>
      answer(`2027-01-0${index + 1}`, { custom_move: mark, custom_first: true }),
    );
    const period = buildCommitmentPeriod(
      plans,
      entries,
      entries.map(({ date }) => date),
      after,
    );
    expect(period.leastConsistent?.id).toBe("custom_move");
    expect(period.recovery).toEqual({ opportunities: 3, recovered: 2 });
  });

  it("counts recorded misses in a row, past days that did not apply", () => {
    const misses = (...statuses: Parameters<typeof tally>[0]) =>
      consecutiveMisses(statuses.map((status, index) => ({ date: String(index), status })));
    expect(misses("done", "missed", "not_applicable", "missed")).toBe(2);
    expect(misses("missed", "missed", "upcoming")).toBe(2);
    expect(misses("missed", "unlogged", "missed")).toBe(1);
    expect(misses("missed", "done")).toBe(0);
  });

  it("points to what is still open today before tomorrow", () => {
    const [first, second] = plan.commitments;
    expect(
      nextOpportunity([
        { commitment: first, status: "missed" },
        { commitment: second, status: "upcoming" },
      ]),
    ).toEqual({ commitment: second, day: "today" });
    expect(nextOpportunity([{ commitment: first, status: "missed" }])).toEqual({
      commitment: first,
      day: "tomorrow",
    });
  });
});

describe("weekly aims", () => {
  const target = (week: string, entries: DailyEntry[] = []) =>
    buildAims(plans, entries, week)[0]?.target;

  it("follows the month the week starts in, and a partial week has no more than its days", () => {
    expect(target("2027-01-03")).toBe(3);
    expect(target("2027-01-31")).toBe(3);
    expect(target("2027-02-07")).toBe(5);
    expect(target("2026-12-27")).toBe(2);
    expect(target("2026-12-20")).toBeUndefined();
  });

  it("is lowered by days that did not apply", () => {
    const away = weekDates("2027-01-03")
      .slice(0, 5)
      .map((date) => answer(date, { priereDuSoir: "not_applicable" }));
    expect(target("2027-01-03", away)).toBe(2);
  });
});

describe("the week's hours", () => {
  const budget = normalizeYearPlan({
    minFreeHours: 5,
    budget: [
      { id: "job", label: "Emploi", hours: 40, kind: "work", confirmed: true, contextId: "c1" },
      { id: "study", label: "Études", hours: 16, kind: "work", confirmed: true },
      { id: "client", label: "Client", hours: 5, kind: "work", confirmed: true },
      { id: "side", label: "Projets", hours: 9, kind: "work" },
      { id: "life", label: "Vie", hours: 97.5, kind: "life" },
    ],
  });

  it("167.5 hours leave 0.5 and are an overload", () => {
    expect(summarizeBudget(budget)).toEqual({
      work: 70,
      life: 97.5,
      committed: 167.5,
      free: 0.5,
      overloaded: true,
      proposed: 9,
    });
  });

  it("a lighter week is planned without touching the year's plan", () => {
    const row = {
      weekStartDate: "2027-01-03",
      lineId: "side",
      plannedHours: 3,
      actualHours: null,
      promisedResult: "",
      done: null,
      blocker: "",
      nextAction: "",
      updatedAt: "",
    };
    expect(summarizeBudget(budget, [row])).toMatchObject({ free: 6.5, overloaded: false });
    expect(summarizeBudget(budget).free).toBe(0.5);
  });

  it("counts a confirmed hour once, for the line of its context", () => {
    const entry = {
      kind: "work",
      taskId: "t1",
      projectId: "p1",
      startAt: "2027-01-04T14:00:00.000Z",
      endAt: "2027-01-04T15:30:00.000Z",
    } as TimeEntry;
    const contexts = [{ id: "t1", contextIds: ["c1"] }];
    const projects = [{ id: "p1", contextIds: ["c1"] }];
    expect(
      measuredHours(budget.budget, [entry, { ...entry, kind: "ignored" }], contexts, projects),
    ).toEqual({ job: 1.5 });
  });

  it("an AI task estimated at 60 minutes that took 75 saved -15, budget unchanged", () => {
    expect(savedMinutes({ estimatedMinutes: 60, handsOnMinutes: 75 })).toBe(-15);
    expect(savedMinutes({ estimatedMinutes: 60, handsOnMinutes: null })).toBeNull();
    expect(summarizeBudget(budget).work).toBe(70);
  });
});

describe("reading a stored plan", () => {
  it("repairs what is missing and drops what cannot be used", () => {
    const read = normalizeYearPlan({
      adherenceTargets: [70, 75, 300],
      commitments: [{ id: "a", label: "A", keys: [] }, null, { id: "b", label: "B", keys: ["x"] }],
    });
    expect(read.adherenceTargets.slice(0, 4)).toEqual([70, 75, 100, 100]);
    expect(read.commitments.map(({ id }) => id)).toEqual(["b"]);
    expect(read.minFreeHours).toBe(5);
  });

  it("a year without a plan follows the closest earlier one", () => {
    expect(yearPlanFor(plans, "2028-03-01")).toBe(plan);
    expect(yearPlanFor(plans, "2026-12-31")).toBeNull();
  });
});

describe("the commitments that read a principle", () => {
  it("counts both the keys and what a Oui implies", () => {
    const read = normalizeYearPlan({
      commitments: [
        { id: "a", label: "A", keys: ["ecriture"], implies: ["priereDuMatin"] },
        { id: "b", label: "B", keys: ["priereDuMatin", "apprentissage"] },
      ],
      aims: [{ key: "priereDuSoir", months: [3] }],
    });
    const ids = (key: PrincipleKey) => commitmentsReading(read, key).map(({ id }) => id);
    expect(ids("priereDuMatin")).toEqual(["a", "b"]);
    expect(ids("ecriture")).toEqual(["a"]);
    expect(ids("priereDuSoir")).toEqual([]);
    expect(commitmentsReading(null, "ecriture")).toEqual([]);
  });
});
