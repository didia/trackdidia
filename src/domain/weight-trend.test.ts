// @vitest-environment node
import { describe, expect, it } from "vitest";
import { addDays } from "../lib/date";
import { emptyHealthDailyRecord } from "./health";
import {
  buildWeightTrend,
  lowestWeight,
  weeklyWeightChange,
  weightPointsFromRecords,
  type WeightPoint,
} from "./weight-trend";

const daily = (start: string, weights: number[]): WeightPoint[] =>
  weights.map((weightKg, index) => ({ date: addDays(start, index), weightKg }));
const trendOf = (points: WeightPoint[]) => buildWeightTrend(points).map(({ trendKg }) => trendKg);

describe("buildWeightTrend", () => {
  it("starts at the first weight and then closes a tenth of the gap each day", () => {
    const trend = trendOf(daily("2026-03-01", [80, 81, 79]));
    expect(trend[0]).toBe(80);
    expect(trend[1]).toBeCloseTo(80.1, 10);
    expect(trend[2]).toBeCloseTo(79.99, 10);
  });

  it("is empty without weights and stays flat on a constant weight", () => {
    expect(buildWeightTrend([])).toEqual([]);
    expect(trendOf(daily("2026-03-01", [80, 80, 80]))).toEqual([80, 80, 80]);
  });

  it("invents no point for missing days, and weighs the next one by the days elapsed", () => {
    const trend = buildWeightTrend([
      { date: "2026-03-01", weightKg: 80 },
      { date: "2026-03-04", weightKg: 90 },
    ]);
    expect(trend.map(({ date }) => date)).toEqual(["2026-03-01", "2026-03-04"]);
    expect(trend[1].trendKg).toBeCloseTo(90 - 10 * 0.9 ** 3, 10);
  });

  it("follows the new weight after a break of months", () => {
    const [, last] = trendOf([
      { date: "2026-01-01", weightKg: 90 },
      { date: "2026-07-01", weightKg: 80 },
    ]);
    expect(last).toBeCloseTo(80, 3);
  });

  it("counts one day across a daylight-saving change", () => {
    const [, last] = trendOf(daily("2026-03-07", [80, 90]));
    expect(last).toBeCloseTo(81, 10);
    const [, autumn] = trendOf(daily("2026-10-31", [80, 90]));
    expect(autumn).toBeCloseTo(81, 10);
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
    ).toEqual([{ date: "2026-03-01", weightKg: 80, trendKg: 80 }]);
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

describe("weeklyWeightChange", () => {
  const line = (days: number, perDay: number) =>
    daily(
      "2026-03-01",
      Array.from({ length: days }, (_, index) => 80 + perDay * index),
    ).map((point) => ({ ...point, trendKg: point.weightKg }));

  it("is seven times the slope of the trend, and reads only the last 14 days", () => {
    expect(weeklyWeightChange(line(30, -0.1))).toBeCloseTo(-0.7, 10);
    const turned = [...line(30, 1).map((point) => ({ ...point, trendKg: 100 }))];
    turned.slice(-14).forEach((point, index) => {
      point.trendKg = 80 + 0.05 * index;
    });
    expect(weeklyWeightChange(turned)).toBeCloseTo(0.35, 10);
  });

  it("is zero on a flat trend", () => {
    expect(weeklyWeightChange(line(14, 0))).toBeCloseTo(0, 10);
  });

  it("says nothing with too few weigh-ins or too short a span", () => {
    expect(weeklyWeightChange([])).toBeNull();
    expect(weeklyWeightChange(line(7, 1))).toBeNull();
    expect(weeklyWeightChange(line(8, 1))).not.toBeNull();
    const [first] = line(1, 0);
    expect(
      weeklyWeightChange([first, { ...first, date: addDays(first.date, 10), trendKg: 79 }]),
    ).toBeNull();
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
