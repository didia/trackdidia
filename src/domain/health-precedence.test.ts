import { describe, expect, it } from "vitest";
import {
  areHealthMergePreferencesDefault,
  getDefaultGroupPrimarySource,
  getGroupPrimarySource,
  HEALTH_PRECEDENCE_GROUP_IDS,
  HEALTH_PRECEDENCE_GROUPS,
  setGroupPrimarySource,
} from "./health-precedence";
import { defaultHealthMergePreferences, HEALTH_METRICS } from "./health";

describe("health precedence groups", () => {
  it("cover every metric two sources report, exactly once", () => {
    const covered = HEALTH_PRECEDENCE_GROUP_IDS.flatMap((id) => HEALTH_PRECEDENCE_GROUPS[id]);
    expect([...covered].sort()).toEqual(
      HEALTH_METRICS.filter((metric) => metric !== "weight").sort(),
    );
  });

  it("reads the default primary of each group", () => {
    expect(getDefaultGroupPrimarySource("sleepBasics")).toBe("google_health");
    expect(getDefaultGroupPrimarySource("sleepDetail")).toBe("oura");
    expect(getDefaultGroupPrimarySource("recovery")).toBe("oura");
    expect(getDefaultGroupPrimarySource("steps")).toBe("google_health");
    expect(getDefaultGroupPrimarySource("calories")).toBe("google_health");
  });

  it("sets the primary for every metric of the group and keeps the other as fallback", () => {
    const next = setGroupPrimarySource(defaultHealthMergePreferences(), "sleepBasics", "oura");
    expect(next.sleepDuration).toEqual(["oura", "google_health"]);
    expect(next.sleepTiming).toEqual(["oura", "google_health"]);
    expect(getGroupPrimarySource(next, "sleepBasics")).toBe("oura");
    // Other groups are untouched.
    expect(next.steps).toEqual(["google_health", "oura"]);
    expect(areHealthMergePreferencesDefault(next)).toBe(false);
  });

  it("does not mutate its input", () => {
    const input = defaultHealthMergePreferences();
    setGroupPrimarySource(input, "steps", "oura");
    expect(input).toEqual(defaultHealthMergePreferences());
  });

  it("reports a group whose metrics disagree as custom (null) until the user picks", () => {
    const custom = defaultHealthMergePreferences();
    custom.hrv = ["google_health", "oura"];
    expect(getGroupPrimarySource(custom, "recovery")).toBeNull();
    const fixed = setGroupPrimarySource(custom, "recovery", "oura");
    expect(getGroupPrimarySource(fixed, "recovery")).toBe("oura");
  });

  it("recognizes the defaults", () => {
    expect(areHealthMergePreferencesDefault(defaultHealthMergePreferences())).toBe(true);
  });
});
