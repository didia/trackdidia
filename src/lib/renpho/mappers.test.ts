// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  isRenphoWeightInPounds,
  mapRenphoRows,
  mapRenphoToDailyRecords,
  mapRenphoTrendPoints,
  readRenphoList,
} from "./mappers";
import { OTHER_ID, OWN_ID, scaleRow } from "./renpho-test-helpers";

const range = { from: "2026-01-01", to: "2026-12-31", fetchedAt: "2026-12-31T12:00:00.000Z" };
const weights = (rows: Record<string, unknown>[]) =>
  mapRenphoToDailyRecords(mapRenphoRows(rows, OWN_ID), range).map(({ date, weightKg }) => [
    date,
    weightKg,
  ]);

describe("mapRenphoRows", () => {
  it("drops every row of another person on the same scale", () => {
    const rows = [
      scaleRow("2026-03-01", 80),
      scaleRow("2026-03-01", 55, { bUserId: OTHER_ID }),
      scaleRow("2026-03-02", 56, { bUserId: OTHER_ID }),
    ];
    expect(weights(rows)).toEqual([["2026-03-01", 80]]);
  });

  it("fails rather than guessing when a row names nobody", () => {
    expect(() => mapRenphoRows([scaleRow("2026-03-01", 80, { bUserId: null })], OWN_ID)).toThrow(
      expect.objectContaining({ code: "invalid_response" }),
    );
  });

  it("drops the weight of a baby held on the scale", () => {
    expect(weights([scaleRow("2026-03-01", 9, { categoryType: 1 })])).toEqual([]);
  });

  it("uses the day where the weigh-in happened, whatever this computer's time zone", () => {
    // 2026-03-02T03:30Z: still March 1 in Toronto, already March 2 in Kinshasa and Kolkata.
    const timeStamp = Date.UTC(2026, 2, 2, 3, 30) / 1000;
    const day = (timeZone: unknown) =>
      mapRenphoRows([scaleRow("2026-03-01", 80, { timeStamp, timeZone })], OWN_ID)[0].date;
    expect(day("-5")).toBe("2026-03-01");
    expect(day("-5:00")).toBe("2026-03-01");
    expect(day("+1")).toBe("2026-03-02");
    expect(day("+5:30")).toBe("2026-03-02");
    expect(day(undefined)).toBe("2026-03-01");
    expect(day("nonsense")).toBe("2026-03-01");
  });

  it("accepts numbers sent as text and skips unusable weights and times", () => {
    expect(
      weights([
        scaleRow("2026-03-01", 80, {
          weight: "80.25",
          timeStamp: String(Date.UTC(2026, 2, 1, 17)),
        }),
        scaleRow("2026-03-02", 0),
        scaleRow("2026-03-03", 80, { weight: "" }),
        scaleRow("2026-03-04", 80, { timeStamp: null }),
      ]),
    ).toEqual([["2026-03-01", 80.25]]);
  });
});

describe("mapRenphoToDailyRecords", () => {
  it("keeps the lowest weigh-in of a day, in date order, inside the range", () => {
    expect(
      weights([
        scaleRow("2026-03-02", 80.4),
        scaleRow("2026-03-01", 81.2),
        scaleRow("2026-03-01", 80.123),
        scaleRow("2026-03-01", 82),
        scaleRow("2025-12-31", 90),
      ]),
    ).toEqual([
      ["2026-03-01", 80.12],
      ["2026-03-02", 80.4],
    ]);
  });

  it("fills nothing but the weight", () => {
    const [record] = mapRenphoToDailyRecords(
      mapRenphoRows([scaleRow("2026-03-01", 80, { bodyfat: 20 })], OWN_ID),
      range,
    );
    const { source, date, weightKg, fetchedAt, ...others } = record;
    expect({ source, date, weightKg, fetchedAt }).toEqual({
      source: "renpho",
      date: "2026-03-01",
      weightKg: 80,
      fetchedAt: range.fetchedAt,
    });
    expect(Object.values(others).every((value) => value === null)).toBe(true);
  });

  it("converts to kilograms when weight and BMI cannot both be metric", () => {
    const bmi = 80 / 1.75 ** 2;
    const rows = [scaleRow("2026-03-01", 176.37, { bmi }), scaleRow("2026-03-02", 177, { bmi })];
    expect(weights(rows)[0]).toEqual(["2026-03-01", 80]);
  });

  it("trusts kilograms for anyone of a possible height, or without a BMI", () => {
    for (const height of [1.2, 1.6, 2.1]) {
      expect(isRenphoWeightInPounds([{ weight: 100, bmi: 100 / height ** 2 }])).toBe(false);
    }
    expect(isRenphoWeightInPounds([{ weight: 176, bmi: null }])).toBe(false);
    // The shortest adults stay detectable: 1.55 m reads as 2.3 m in pounds.
    expect(isRenphoWeightInPounds([{ weight: 60 / 0.45359237, bmi: 60 / 1.56 ** 2 }])).toBe(true);
  });
});

describe("mapRenphoTrendPoints", () => {
  it("prefers the day RENPHO names and falls back to the time", () => {
    const timeStamp = new Date("2026-03-01T12:00:00").getTime() / 1000;
    expect(
      mapRenphoTrendPoints([
        { timeStamp, value: 80, groupDay: "2026-02-28" },
        { timeStamp, value: "80.5", groupDay: "28/02" },
        { timeStamp, value: null },
      ]).map(({ date, weight }) => [date, weight]),
    ).toEqual([
      ["2026-02-28", 80],
      ["2026-03-01", 80.5],
    ]);
  });
});

describe("readRenphoList", () => {
  it("reads both list shapes and refuses anything else", () => {
    expect(readRenphoList(null)).toEqual([]);
    expect(readRenphoList([{ a: 1 }])).toEqual([{ a: 1 }]);
    expect(readRenphoList({ list: [{ a: 1 }] })).toEqual([{ a: 1 }]);
    expect(readRenphoList({ list: null })).toEqual([]);
    for (const bad of ["text", [1], { list: "x" }]) {
      expect(() => readRenphoList(bad)).toThrow(
        expect.objectContaining({ code: "invalid_response" }),
      );
    }
  });
});
