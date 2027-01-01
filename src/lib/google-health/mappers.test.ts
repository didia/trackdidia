import { describe, expect, it } from "vitest";
import {
  buildGoogleHealthRecords,
  civilDateAtOffset,
  civilDateInTimeZone,
  civilDateToString,
  mapDailyRollup,
  mapHeartRateVariability,
  mapRestingHeartRate,
  mapSleepSessions,
  parseUtcOffsetSeconds,
  readNumber,
  sleepWakeDate,
} from "./mappers";

// SYNTHETIC fixtures shaped like the official docs (never real health data).
const sleepPoint = (overrides: {
  start: string;
  end: string;
  offset?: string;
  main?: boolean | undefined;
  minutesAsleep?: string;
  inPeriod?: string;
  type?: string;
  stagesSummary?: { type: string; minutes: string }[];
  stages?: { startTime: string; endTime: string; type: string }[];
  civilEndDate?: { year: number; month: number; day: number };
  updateTime?: string;
}) => ({
  dataPointName: "users/u/dataTypes/sleep/dataPoints/1",
  sleep: {
    interval: {
      startTime: overrides.start,
      startUtcOffset: overrides.offset ?? "0s",
      endTime: overrides.end,
      endUtcOffset: overrides.offset ?? "0s",
      ...(overrides.civilEndDate
        ? { civilEndTime: { date: overrides.civilEndDate, time: { hours: 6 } } }
        : {}),
    },
    type: overrides.type ?? "STAGES",
    ...(overrides.stages ? { stages: overrides.stages } : {}),
    metadata: {
      processed: true,
      ...(overrides.main === undefined ? {} : { mainSleep: overrides.main }),
    },
    summary: {
      minutesInSleepPeriod: overrides.inPeriod ?? "464",
      ...(overrides.minutesAsleep === undefined ? {} : { minutesAsleep: overrides.minutesAsleep }),
      ...(overrides.stagesSummary ? { stagesSummary: overrides.stagesSummary } : {}),
    },
    ...(overrides.updateTime ? { updateTime: overrides.updateTime } : {}),
  },
});

const FULL_SUMMARY = [
  { type: "AWAKE", minutes: "56" },
  { type: "LIGHT", minutes: "198" },
  { type: "DEEP", minutes: "114" },
  { type: "REM", minutes: "94" },
];

const RANGE = { from: "2026-03-01", to: "2026-03-31" };

describe("value readers", () => {
  it("reads int64 strings and numbers, null otherwise", () => {
    expect(readNumber("407")).toBe(407);
    expect(readNumber(12.5)).toBe(12.5);
    expect(readNumber("")).toBeNull();
    expect(readNumber("abc")).toBeNull();
    expect(readNumber(undefined)).toBeNull();
    expect(readNumber(Number.NaN)).toBeNull();
  });

  it("converts civil dates and rejects impossible ones", () => {
    expect(civilDateToString({ year: 2026, month: 3, day: 4 })).toBe("2026-03-04");
    expect(civilDateToString({ year: 2026, month: 2, day: 30 })).toBeNull();
    expect(civilDateToString({ year: 2026, month: 3 })).toBeNull();
    expect(civilDateToString(null)).toBeNull();
  });

  it("parses UTC offsets", () => {
    expect(parseUtcOffsetSeconds("-14400s")).toBe(-14400);
    expect(parseUtcOffsetSeconds("3600s")).toBe(3600);
    expect(parseUtcOffsetSeconds("0s")).toBe(0);
    expect(parseUtcOffsetSeconds("1h")).toBeNull();
    expect(parseUtcOffsetSeconds(undefined)).toBeNull();
  });
});

describe("local-day attribution", () => {
  it("uses the recorded offset, not the UTC date of the instant", () => {
    // 2026-04-21T03:30Z at UTC-4 is 23:30 on the 20th locally.
    expect(civilDateAtOffset("2026-04-21T03:30:00Z", -14400)).toBe("2026-04-20");
    // 2026-04-20T23:30Z at UTC+2 is already the 21st.
    expect(civilDateAtOffset("2026-04-20T23:30:00Z", 7200)).toBe("2026-04-21");
  });

  it("prefers the civil end time when present", () => {
    expect(
      sleepWakeDate(
        {
          endTime: "2026-04-21T03:30:00Z",
          endUtcOffset: "-14400s",
          civilEndTime: { date: { year: 2026, month: 4, day: 19 } },
        },
        "UTC",
      ),
    ).toBe("2026-04-19");
  });

  it("falls back to the IANA zone, across a DST transition", () => {
    // New York springs forward on 2026-03-08 (EST -> EDT at 07:00Z).
    expect(civilDateInTimeZone("2026-03-08T06:30:00Z", "America/New_York")).toBe("2026-03-08");
    expect(civilDateInTimeZone("2026-03-08T07:30:00Z", "America/New_York")).toBe("2026-03-08");
    // 03:30Z on the 9th is 23:30 EDT on the 8th: the 23-hour DST day still ends here.
    expect(civilDateInTimeZone("2026-03-09T03:30:00Z", "America/New_York")).toBe("2026-03-08");
    expect(civilDateInTimeZone("2026-03-09T04:30:00Z", "America/New_York")).toBe("2026-03-09");
    expect(civilDateInTimeZone("2026-03-09T04:30:00Z", "Not/AZone")).toBeNull();
    expect(sleepWakeDate({ endTime: "2026-03-09T03:30:00Z" }, "America/New_York")).toBe(
      "2026-03-08",
    );
    expect(sleepWakeDate({ endTime: "2026-03-09T03:30:00Z" }, undefined)).toBeNull();
  });
});

describe("mapSleepSessions", () => {
  it("maps a main STAGES session with summary, stages and efficiency", () => {
    const result = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-03-03T20:57:30Z",
          end: "2026-03-04T04:41:30Z",
          main: true,
          minutesAsleep: "407",
          stagesSummary: FULL_SUMMARY,
          updateTime: "2026-03-04T04:43:40.937183Z",
        }),
      ],
      RANGE,
    );
    expect([...result.keys()]).toEqual(["2026-03-04"]);
    expect(result.get("2026-03-04")).toEqual({
      sleepMinutes: 407,
      sleepStart: "2026-03-03T20:57:30.000Z",
      sleepEnd: "2026-03-04T04:41:30.000Z",
      sleepStages: { deepMin: 114, remMin: 94, lightMin: 198, awakeMin: 56 },
      sleepEfficiency: 88,
      sourceUpdatedAt: "2026-03-04T04:43:40.937183Z",
    });
  });

  it("attributes a session crossing midnight to the wake-up date in the recorded offset", () => {
    // Slept 22:00 on the 20th to 06:30 on the 21st, UTC-4 (end 10:30Z).
    const result = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-04-21T02:00:00Z",
          end: "2026-04-21T10:30:00Z",
          offset: "-14400s",
          main: true,
          minutesAsleep: "455",
        }),
      ],
      { from: "2026-04-01", to: "2026-04-30" },
    );
    expect([...result.keys()]).toEqual(["2026-04-21"]);
  });

  it("does not move a late-evening wake-up to the next UTC day", () => {
    // Night-shift sleep ending 23:30 local on the 20th (03:30Z on the 21st at UTC-4).
    const result = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-04-20T19:00:00Z",
          end: "2026-04-21T03:30:00Z",
          offset: "-14400s",
          main: true,
          minutesAsleep: "400",
        }),
      ],
      { from: "2026-04-01", to: "2026-04-30" },
    );
    expect([...result.keys()]).toEqual(["2026-04-20"]);
  });

  it("ignores naps, keeps the longest main session of a day and treats a missing flag as main", () => {
    const result = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-03-04T13:00:00Z",
          end: "2026-03-04T14:00:00Z",
          main: false,
          minutesAsleep: "55",
        }),
        sleepPoint({
          start: "2026-03-03T23:00:00Z",
          end: "2026-03-04T04:00:00Z",
          main: true,
          minutesAsleep: "280",
        }),
        sleepPoint({
          start: "2026-03-04T05:00:00Z",
          end: "2026-03-04T07:00:00Z",
          minutesAsleep: "110",
        }),
      ],
      RANGE,
    );
    expect(result.get("2026-03-04")?.sleepMinutes).toBe(280);
  });

  it("prefers Google's explicit mainSleep over a longer unflagged session", () => {
    const staged = sleepPoint({
      start: "2026-03-03T21:00:00Z",
      end: "2026-03-04T04:40:00Z",
      main: true,
      minutesAsleep: "400",
      stagesSummary: FULL_SUMMARY,
    });
    const classic = sleepPoint({
      start: "2026-03-03T20:00:00Z",
      end: "2026-03-04T05:10:00Z",
      type: "CLASSIC",
      minutesAsleep: "430",
    });
    for (const order of [
      [staged, classic],
      [classic, staged],
    ]) {
      const day = mapSleepSessions(order, RANGE).get("2026-03-04");
      expect(day?.sleepMinutes).toBe(400);
      expect(day?.sleepStages).not.toBeNull();
    }
  });

  it("falls back to the longest unflagged session, then to a deterministic tie-break", () => {
    const short = sleepPoint({
      start: "2026-03-03T22:00:00Z",
      end: "2026-03-04T05:00:00Z",
      minutesAsleep: "300",
    });
    const long = sleepPoint({
      start: "2026-03-03T21:00:00Z",
      end: "2026-03-04T06:00:00Z",
      minutesAsleep: "420",
    });
    expect(mapSleepSessions([short, long], RANGE).get("2026-03-04")?.sleepMinutes).toBe(420);

    const earlier = sleepPoint({
      start: "2026-03-03T21:00:00Z",
      end: "2026-03-04T05:00:00Z",
      minutesAsleep: "400",
    });
    const later = sleepPoint({
      start: "2026-03-03T22:00:00Z",
      end: "2026-03-04T06:00:00Z",
      minutesAsleep: "400",
    });
    for (const order of [
      [earlier, later],
      [later, earlier],
    ]) {
      expect(mapSleepSessions(order, RANGE).get("2026-03-04")?.sleepEnd).toBe(
        "2026-03-04T06:00:00.000Z",
      );
    }
  });

  it("ignores a session flagged nap even without a mainSleep flag", () => {
    const point = sleepPoint({
      start: "2026-03-04T13:00:00Z",
      end: "2026-03-04T14:00:00Z",
      minutesAsleep: "55",
    });
    (point.sleep.metadata as Record<string, unknown>).nap = true;
    expect(mapSleepSessions([point], RANGE).size).toBe(0);
  });

  it("drops nap-only days, malformed points and dates outside the range", () => {
    const result = mapSleepSessions(
      [
        sleepPoint({ start: "2026-03-04T13:00:00Z", end: "2026-03-04T14:00:00Z", main: false }),
        { sleep: { interval: { startTime: "bad", endTime: "worse" } } },
        { nothing: true },
        null,
        sleepPoint({
          start: "2026-02-10T22:00:00Z",
          end: "2026-02-11T06:00:00Z",
          main: true,
          minutesAsleep: "400",
        }),
      ],
      RANGE,
    );
    expect(result.size).toBe(0);
  });

  it("computes stage minutes from intervals when there is no summary, and null for CLASSIC", () => {
    const stages = [
      { startTime: "2026-03-03T22:00:00Z", endTime: "2026-03-03T23:00:00Z", type: "LIGHT" },
      { startTime: "2026-03-03T23:00:00Z", endTime: "2026-03-04T00:30:00Z", type: "DEEP" },
      { startTime: "2026-03-04T00:30:00Z", endTime: "2026-03-04T00:40:00Z", type: "AWAKE" },
      { startTime: "2026-03-04T00:40:00Z", endTime: "2026-03-04T01:10:00Z", type: "REM" },
    ];
    const staged = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-03-03T22:00:00Z",
          end: "2026-03-04T01:10:00Z",
          main: true,
          stages,
        }),
      ],
      RANGE,
    ).get("2026-03-04");
    expect(staged?.sleepStages).toEqual({ deepMin: 90, remMin: 30, lightMin: 60, awakeMin: 10 });
    // No minutesAsleep: asleep = light + deep + rem.
    expect(staged?.sleepMinutes).toBe(180);

    const classic = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-03-03T22:00:00Z",
          end: "2026-03-04T06:00:00Z",
          main: true,
          type: "CLASSIC",
          minutesAsleep: "430",
          stages,
        }),
      ],
      RANGE,
    ).get("2026-03-04");
    expect(classic?.sleepStages).toBeNull();
    expect(classic?.sleepMinutes).toBe(430);
  });

  it("keeps nulls for what the session does not report", () => {
    const day = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-03-03T22:00:00Z",
          end: "2026-03-04T06:00:00Z",
          main: true,
          inPeriod: "0",
        }),
      ],
      RANGE,
    ).get("2026-03-04");
    expect(day).toMatchObject({
      sleepMinutes: null,
      sleepStages: null,
      sleepEfficiency: null,
      sourceUpdatedAt: null,
    });
  });
});

describe("daily rollups and daily types", () => {
  const civil = (day: number) => ({ date: { year: 2026, month: 7, day }, time: {} });

  it("maps steps countSum strings per civil start date and skips unworn windows", () => {
    const result = mapDailyRollup(
      [
        { civilStartTime: civil(28), civilEndTime: civil(29), steps: { countSum: "8430" } },
        { civilStartTime: civil(29), civilEndTime: civil(30), steps: { countSum: "0" } },
        { civilStartTime: civil(30), civilEndTime: civil(31) },
        { civilStartTime: civil(31), steps: { countSum: "-5" } },
        { steps: { countSum: "10" } },
      ],
      "steps",
      { from: "2026-07-01", to: "2026-07-31" },
    );
    expect([...result]).toEqual([
      ["2026-07-28", 8430],
      ["2026-07-29", 0],
    ]);
  });

  it("maps total and active calories (kcalSum) and respects the range", () => {
    const range = { from: "2026-07-29", to: "2026-07-29" };
    const points = [
      { civilStartTime: civil(28), totalCalories: { kcalSum: 2100 } },
      { civilStartTime: civil(29), totalCalories: { kcalSum: 2310.5 } },
    ];
    expect(mapDailyRollup(points, "totalCalories", range).get("2026-07-29")).toBe(2310.5);
    expect(mapDailyRollup(points, "totalCalories", range).size).toBe(1);
    expect(
      mapDailyRollup(
        [{ civilStartTime: civil(29), activeEnergyBurned: { kcalSum: "640" } }],
        "activeEnergyBurned",
        range,
      ).get("2026-07-29"),
    ).toBe(640);
  });

  it("maps daily resting heart rate and HRV by their civil date", () => {
    const range = { from: "2026-03-01", to: "2026-03-31" };
    expect(
      mapRestingHeartRate(
        [
          {
            dailyRestingHeartRate: {
              date: { year: 2026, month: 3, day: 4 },
              beatsPerMinute: "58",
              dailyRestingHeartRateMetadata: { calculationMethod: "WITH_SLEEP" },
            },
          },
          {
            dailyRestingHeartRate: { date: { year: 2026, month: 4, day: 4 }, beatsPerMinute: "60" },
          },
        ],
        range,
      ),
    ).toEqual(new Map([["2026-03-04", 58]]));
    expect(
      mapHeartRateVariability(
        [
          {
            dailyHeartRateVariability: {
              date: { year: 2026, month: 3, day: 4 },
              averageHeartRateVariabilityMilliseconds: 41.2,
              entropy: 2.1,
            },
          },
          { dailyHeartRateVariability: { date: { year: 2026, month: 3, day: 5 }, entropy: 2.2 } },
        ],
        range,
      ),
    ).toEqual(new Map([["2026-03-04", 41.2]]));
  });
});

describe("buildGoogleHealthRecords", () => {
  it("groups every data type per local day, null for the rest, sorted, from an injected clock", () => {
    const sleep = mapSleepSessions(
      [
        sleepPoint({
          start: "2026-03-03T20:57:30Z",
          end: "2026-03-04T04:41:30Z",
          main: true,
          minutesAsleep: "407",
          stagesSummary: FULL_SUMMARY,
        }),
      ],
      RANGE,
    );
    const records = buildGoogleHealthRecords(
      {
        sleep,
        steps: new Map([
          ["2026-03-05", 9000],
          ["2026-03-04", 8000],
        ]),
        totalCalories: new Map([["2026-03-04", 2400]]),
        activeCalories: new Map([["2026-03-04", 600]]),
        restingHeartRate: new Map([["2026-03-04", 57]]),
        hrvMs: new Map([["2026-03-06", 44]]),
      },
      "2026-03-07T10:00:00.000Z",
    );
    expect(records.map((record) => record.date)).toEqual([
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
    ]);
    expect(records[0]).toEqual({
      source: "google_health",
      date: "2026-03-04",
      sleepMinutes: 407,
      sleepStart: "2026-03-03T20:57:30.000Z",
      sleepEnd: "2026-03-04T04:41:30.000Z",
      sleepStages: { deepMin: 114, remMin: 94, lightMin: 198, awakeMin: 56 },
      sleepEfficiency: 88,
      sleepScore: null,
      readinessScore: null,
      hrvMs: null,
      restingHeartRate: 57,
      steps: 8000,
      activeCalories: 600,
      totalCalories: 2400,
      weightKg: null,
      sourceUpdatedAt: null,
      fetchedAt: "2026-03-07T10:00:00.000Z",
    });
    expect(records[1]).toMatchObject({ steps: 9000, sleepMinutes: null, sleepStart: null });
    expect(records[2]).toMatchObject({ hrvMs: 44, steps: null });
  });

  it("returns nothing when there is no data", () => {
    expect(buildGoogleHealthRecords({}, "2026-03-07T10:00:00.000Z")).toEqual([]);
  });
});
