import { describe, expect, it } from "vitest";
import { defaultHealthConnection, defaultHealthMergePreferences } from "../../domain/health";
import type { HealthSyncSummary } from "./service";
import { makeRecord } from "./test-helpers";
import {
  buildHealthConnectInput,
  buildHealthPreviewDays,
  buildRenphoConnectInput,
  collectHealthConnectNotes,
  describeHealthSync,
  formatSleepMinutes,
  getHealthCardState,
  getHealthSectionGate,
  healthPreviewRange,
} from "./ui-state";

describe("getHealthCardState", () => {
  const base = defaultHealthConnection("oura");
  it("distinguishes not configured, disconnected, connected, reconnect and error", () => {
    expect(getHealthCardState(base, false)).toBe("not_configured");
    expect(getHealthCardState(base, true)).toBe("disconnected");
    expect(getHealthCardState({ ...base, connected: true }, true)).toBe("connected");
    expect(getHealthCardState({ ...base, connected: true, needsReconnect: true }, true)).toBe(
      "needs_reconnect",
    );
    expect(
      getHealthCardState(
        { ...base, connected: true, lastSyncStatus: "error", lastError: "boom" },
        true,
      ),
    ).toBe("error");
  });

  it("prefers reconnection over a stored error", () => {
    expect(
      getHealthCardState(
        {
          ...base,
          connected: true,
          needsReconnect: true,
          lastSyncStatus: "error",
          lastError: "x",
        },
        true,
      ),
    ).toBe("needs_reconnect");
  });
});

describe("buildHealthConnectInput", () => {
  it("reuses the saved client when only the saved id is present", () => {
    expect(buildHealthConnectInput("abc", "", "abc")).toEqual({});
    expect(buildHealthConnectInput(" abc ", "", "abc")).toEqual({});
  });
  it("sends the typed id and secret, trimmed", () => {
    expect(buildHealthConnectInput(" id ", " s3cret ", "")).toEqual({
      clientId: "id",
      clientSecret: "s3cret",
    });
  });
  it("forwards a changed id without a secret so the service rejects it", () => {
    expect(buildHealthConnectInput("new", "", "old")).toEqual({
      clientId: "new",
      clientSecret: "",
    });
  });
  it("forwards a cleared id so the service rejects it instead of reusing the saved client", () => {
    expect(buildHealthConnectInput("", "", "old")).toEqual({ clientId: "", clientSecret: "" });
  });
  it("forwards nothing useful when everything is empty", () => {
    expect(buildHealthConnectInput("", "", "")).toEqual({});
  });
});

describe("buildHealthPreviewDays", () => {
  const today = "2026-12-09";
  const prefs = defaultHealthMergePreferences();

  it("covers the seven local days ending today, newest first, with empty cells", () => {
    expect(healthPreviewRange(today)).toEqual({ from: "2026-12-03", to: "2026-12-09" });
    const days = buildHealthPreviewDays([], today, prefs);
    expect(days.map((day) => day.date)).toEqual([
      "2026-12-09",
      "2026-12-08",
      "2026-12-07",
      "2026-12-06",
      "2026-12-05",
      "2026-12-04",
      "2026-12-03",
    ]);
    expect(days[0]?.sleepMinutes).toEqual({
      value: null,
      source: null,
      disagreement: false,
      alternatives: [],
    });
  });

  it("uses the engine: precedence, source and disagreement", () => {
    const days = buildHealthPreviewDays(
      [
        makeRecord("google_health", "2026-12-09", { sleepMinutes: 480, steps: 9000 }),
        makeRecord("oura", "2026-12-09", { sleepMinutes: 400, steps: 9100 }),
        makeRecord("oura", "2026-12-08", { sleepMinutes: 410, steps: null }),
        makeRecord("oura", "2026-11-01", { sleepMinutes: 100 }),
      ],
      today,
      prefs,
    );
    const first = days[0];
    expect(first?.sleepMinutes.value).toBe(480);
    expect(first?.sleepMinutes.source).toBe("google_health");
    expect(first?.sleepMinutes.disagreement).toBe(true);
    expect(first?.sleepMinutes.alternatives).toEqual([{ source: "oura", value: 400 }]);
    expect(first?.steps.disagreement).toBe(false);
    expect(days[1]?.sleepMinutes.source).toBe("oura");
    expect(days[1]?.steps.value).toBeNull();
    expect(days.some((day) => day.date === "2026-11-01")).toBe(false);
  });

  it("honours reversed preferences", () => {
    const reversed = { ...prefs, sleepDuration: ["oura", "google_health"] as const };
    const days = buildHealthPreviewDays(
      [
        makeRecord("google_health", today, { sleepMinutes: 480 }),
        makeRecord("oura", today, { sleepMinutes: 470 }),
      ],
      today,
      { ...prefs, sleepDuration: [...reversed.sleepDuration] },
    );
    expect(days[0]?.sleepMinutes.source).toBe("oura");
  });
});

describe("formatSleepMinutes", () => {
  it("formats hours and padded minutes", () => {
    expect(formatSleepMinutes(450)).toBe("7 h 30");
    expect(formatSleepMinutes(425)).toBe("7 h 05");
    expect(formatSleepMinutes(0)).toBe("0 h 00");
    expect(formatSleepMinutes(null)).toBeNull();
  });
});

describe("getHealthSectionGate", () => {
  const usable = { browserPreview: false, personalProfile: true, syncAvailable: true };
  it("explains the most specific reason first", () => {
    expect(getHealthSectionGate(usable)).toBeNull();
    expect(getHealthSectionGate({ ...usable, syncAvailable: false })).toBe("unavailable");
    expect(getHealthSectionGate({ ...usable, personalProfile: false, syncAvailable: false })).toBe(
      "workProfile",
    );
    expect(getHealthSectionGate({ ...usable, browserPreview: true, syncAvailable: false })).toBe(
      "browserPreview",
    );
  });
});

const summaryWith = (
  overrides: Partial<HealthSyncSummary["results"][number]> = {},
): HealthSyncSummary => ({
  startedAt: "2026-12-09T10:00:00.000Z",
  finishedAt: "2026-12-09T10:00:01.000Z",
  forced: true,
  changed: false,
  results: [
    {
      source: "oura",
      status: "synced",
      from: "2026-12-01",
      to: "2026-12-09",
      recordCount: 3,
      changed: false,
      warnings: ["partiel"],
      error: null,
      ...overrides,
    },
  ],
});

describe("describeHealthSync", () => {
  it("reports unavailable without a run or without a result for the source", () => {
    expect(describeHealthSync(null, "oura").outcome).toBe("unavailable");
    expect(describeHealthSync(summaryWith(), "google_health").outcome).toBe("unavailable");
  });

  it("keeps the source's status, count, warnings and error", () => {
    expect(describeHealthSync(summaryWith(), "oura")).toEqual({
      outcome: "synced",
      recordCount: 3,
      warnings: ["partiel"],
      error: null,
    });
  });
});

describe("collectHealthConnectNotes", () => {
  it("merges consent warnings with the backfill's warnings and error, without repeats", () => {
    const notes = collectHealthConnectNotes(
      {
        ok: true,
        connection: defaultHealthConnection("oura"),
        warnings: [{ code: "partial_scopes", message: "partiel" }],
        sync: summaryWith({ status: "failed", error: "panne" }),
      },
      "oura",
    );
    expect(notes).toEqual(["partiel", "panne"]);
  });
});

describe("buildRenphoConnectInput", () => {
  const saved = { email: "a@example.com", readAccount: "main@example.com" };

  it("reuses the saved account when nothing was changed", () => {
    expect(
      buildRenphoConnectInput(
        { email: " a@example.com", password: "", readAccount: "main@example.com " },
        saved,
      ),
    ).toEqual({});
  });

  it("asks for the password again when the account or the one to read changed", () => {
    for (const draft of [
      { email: "b@example.com", readAccount: saved.readAccount },
      { email: saved.email, readAccount: null },
    ]) {
      expect(buildRenphoConnectInput({ ...draft, password: "" }, saved)).toEqual({
        clientId: draft.email,
        clientSecret: "",
        readAccount: draft.readAccount,
      });
    }
  });

  it("sends a typed password as it is", () => {
    expect(
      buildRenphoConnectInput(
        { email: "a@example.com", password: " p ", readAccount: null },
        saved,
      ),
    ).toMatchObject({ clientSecret: " p " });
  });
});
