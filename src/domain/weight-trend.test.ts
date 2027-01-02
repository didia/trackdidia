// @vitest-environment node
import { describe, expect, it } from "vitest";
import { addDays } from "../lib/date";
import { emptyHealthDailyRecord } from "./health";
import {
  buildWeightTrend,
  lowestWeight,
  weightPointsFromRecords,
  type WeightPoint,
} from "./weight-trend";

const daily = (start: string, weights: number[]): WeightPoint[] =>
  weights.map((weightKg, index) => ({ date: addDays(start, index), weightKg }));
const trendOf = (points: WeightPoint[]) => buildWeightTrend(points).map(({ trendKg }) => trendKg);

describe("buildWeightTrend", () => {
  it("starts on the weight itself, then reads equally far on each side", () => {
    const [first, second, middle] = trendOf(daily("2026-03-01", [80, 82, 84, 82, 80]));
    expect(first).toBe(80);
    // One day each side. Past: mean 81, then 80, then 82. Future: mean 83, then 84, then 82.
    expect(second).toBeCloseTo((81.01 + 82.99) / 2, 10);
    // Two days each side, both reading 80, 82, 84 towards the middle.
    const side = [80, 82, 84].reduce((average, weight) => average + 0.1 * (weight - average), 82);
    expect(middle).toBeCloseTo(side, 10);
  });

  it("ends on an average, not on the last weight", () => {
    const steady = Array<number>(40).fill(80);
    const newest = trendOf(daily("2026-03-01", [...steady, 81])).at(-1);
    expect(newest).toBeGreaterThan(80.2);
    expect(newest).toBeLessThan(80.4);
  });

  it("does not count the estimated later days as days on each side", () => {
    const trend = buildWeightTrend(daily("2026-03-01", Array<number>(40).fill(80)));
    const reach = trend.map(({ reachDays }) => reachDays);
    expect(reach.slice(0, 3)).toEqual([0, 1, 2]);
    expect(reach.slice(-3)).toEqual([2, 1, 0]);
  });

  it("reads the missing later days on the line of the last two weeks", () => {
    // Least squares over three days: mean 82 on the middle day, 0.85 more each day.
    const weights = [81, 82.3, 82.7];
    const ema = (values: number[]): number =>
      values.reduce(
        (average, weight) => average + 0.1 * (weight - average),
        values.reduce((sum, weight) => sum + weight, 0) / values.length,
      );
    const before = ema(weights);
    const after = ema([82 + 3 * 0.85, 82 + 2 * 0.85, 82.7]);
    expect(trendOf(daily("2026-03-01", weights)).at(-1)).toBeCloseTo((before + after) / 2, 10);
  });

  it("goes back to the weight of the day after two weeks or more without one", () => {
    const points = daily(
      "2026-03-01",
      Array.from({ length: 40 }, (_, index) => 80 + (index % 3)),
    );
    const resumed = [...points, { date: addDays("2026-03-01", 57), weightKg: 84 }];
    expect(Math.abs((trendOf(resumed).at(-1) as number) - 84)).toBeLessThan(0.05);
    // The next morning is averaged with it again.
    const next = trendOf([...resumed, { date: addDays("2026-03-01", 58), weightKg: 83 }]).at(-1);
    expect(next).toBeGreaterThan(83.5);
  });

  it("is empty without weights, stays flat on a constant weight and follows a straight line", () => {
    expect(buildWeightTrend([])).toEqual([]);
    for (const value of trendOf(daily("2026-03-01", Array<number>(90).fill(80))))
      expect(value).toBeCloseTo(80, 10);
    const line = Array.from({ length: 90 }, (_, index) => 80 - index * 0.05);
    trendOf(daily("2026-03-01", line)).forEach((value, index) => {
      expect(value).toBeCloseTo(line[index], 10);
    });
  });

  it("spreads one odd weight over both sides, and no further than 30 days", () => {
    const weights = Array<number>(121).fill(80);
    weights[60] = 90;
    const trend = trendOf(daily("2026-03-01", weights));
    expect(trend[59]).toBeCloseTo(trend[61], 10);
    expect(trend[60]).toBeGreaterThan(trend[59]);
    expect(trend[60]).toBeLessThan(81.1);
    expect(trend[30]).toBeGreaterThan(80.001);
    expect(trend[29]).toBeCloseTo(80, 10);
    expect(trend[91]).toBeCloseTo(80, 10);
  });

  it("fills missing days on a straight line without returning them", () => {
    const sparse = buildWeightTrend([
      { date: "2026-03-01", weightKg: 80 },
      { date: "2026-03-04", weightKg: 83 },
      { date: "2026-03-06", weightKg: 82 },
    ]);
    const filled = buildWeightTrend(daily("2026-03-01", [80, 81, 82, 83, 82.5, 82]));
    expect(sparse.map(({ date }) => date)).toEqual(["2026-03-01", "2026-03-04", "2026-03-06"]);
    expect(sparse[1].trendKg).toBeCloseTo(filled[3].trendKg, 10);
  });

  it("starts again after a break of more than 30 days", () => {
    const before = daily("2026-01-01", [90, 91, 90, 92]);
    const resumed = (start: string) => daily(start, [80, 81, 80]);
    const alone = buildWeightTrend(resumed("2026-02-04"));
    expect(buildWeightTrend([...before, ...resumed("2026-02-04")]).slice(4)).toEqual(alone);
    const joined = buildWeightTrend([...before, ...resumed("2026-02-03")]);
    expect(joined[4].trendKg).toBeGreaterThan(80.1);
  });

  it("moves the recent days, not the settled ones, when a weigh-in arrives", () => {
    const points = daily(
      "2026-03-01",
      Array.from({ length: 60 }, (_, index) => 80 + (index % 3)),
    );
    const earlier = trendOf(points);
    const later = trendOf([...points, { date: addDays("2026-03-01", 60), weightKg: 90 }]);
    expect(later[29]).toBe(earlier[29]);
    expect(later[59]).toBeGreaterThan(earlier[59]);
  });

  it("counts one day across a daylight-saving change", () => {
    for (const start of ["2026-03-07", "2026-10-31"]) {
      const [, middle] = trendOf(daily(start, [80, 82, 80]));
      expect(middle).toBeCloseTo(81.01, 10);
    }
  });

  it("gives the same trend whatever the order of the import", () => {
    const points = daily("2026-03-01", [80, 81, 79, 80.5]);
    const expected = buildWeightTrend(points);
    expect(buildWeightTrend([points[2], points[0], points[3], points[1]])).toEqual(expected);
  });

  it("counts the lowest of several weights on one day", () => {
    expect(
      buildWeightTrend([
        { date: "2026-03-01", weightKg: 81 },
        { date: "2026-03-01", weightKg: 80 },
        { date: "2026-03-01", weightKg: 82 },
      ]),
    ).toEqual([
      { date: "2026-03-01", weightKg: 80, trendKg: 80, reachDays: 0, weeklyChangeKg: null },
    ]);
    expect(lowestWeight([81, 0, Number.NaN, 80])).toBe(80);
    expect(lowestWeight([0])).toBeNull();
  });

  it("ignores impossible dates and weights", () => {
    expect(
      buildWeightTrend([
        { date: "2026-02-30", weightKg: 80 },
        { date: "2026-03-01", weightKg: 0 },
        { date: "2026-03-02", weightKg: Number.NaN },
      ]),
    ).toEqual([]);
  });
});

describe("weeklyChangeKg", () => {
  const line = (days: number) =>
    daily(
      "2026-03-01",
      Array.from({ length: days }, (_, index) => 80 - index * 0.1),
    );
  const rates = (points: WeightPoint[]) =>
    buildWeightTrend(points).map(({ weeklyChangeKg }) => weeklyChangeKg);

  it("is half of what the trend moved in 14 days", () => {
    expect(rates(line(40)).at(-1)).toBeCloseTo(-0.7, 10);
    const points = daily(
      "2026-03-01",
      Array.from({ length: 40 }, (_, index) => 80 + (index % 4)),
    );
    const trend = buildWeightTrend(points);
    expect(trend[39].weeklyChangeKg).toBeCloseTo((trend[39].trendKg - trend[25].trendKg) / 2, 10);
  });

  it("needs 14 days, and starts again after a long break", () => {
    expect(rates(line(14)).at(-1)).toBeNull();
    expect(rates(line(15)).at(-1)).not.toBeNull();
    expect(rates([...line(40), { date: "2026-08-01", weightKg: 80 }]).at(-1)).toBeNull();
  });

  it("reads the trend of a day without weigh-in", () => {
    const points = line(40);
    expect(rates(points.filter((_, index) => index !== 25)).at(-1)).toBeCloseTo(-0.7, 10);
  });
});

describe("weightPointsFromRecords", () => {
  it("keeps the days with a weight, oldest first, with their source", () => {
    const at = "2026-03-05T12:00:00.000Z";
    const records = [
      { ...emptyHealthDailyRecord("renpho", "2026-03-04", at), weightKg: 80 },
      { ...emptyHealthDailyRecord("oura", "2026-03-03", at), steps: 9000 },
      { ...emptyHealthDailyRecord("renpho", "2026-03-02", at), weightKg: 81 },
      emptyHealthDailyRecord("renpho", "2026-03-01", at),
    ];
    expect(weightPointsFromRecords(records)).toEqual([
      { date: "2026-03-02", weightKg: 81, source: "renpho" },
      { date: "2026-03-04", weightKg: 80, source: "renpho" },
    ]);
    expect(weightPointsFromRecords([])).toEqual([]);
  });
});
