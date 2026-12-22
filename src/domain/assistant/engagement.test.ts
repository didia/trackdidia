import { describe, expect, it } from "vitest";
import { computeEngagement, reminderStep } from "./engagement";

const today = "2026-03-20";
const facts = (lastClosed: string | null, lastActivity: string | null) => ({
  today,
  lastClosed,
  lastActivity,
});
const state = (
  lastClosed: string | null,
  lastActivity: string | null,
  input: Parameters<typeof computeEngagement>[1] = {},
) => computeEngagement(facts(lastClosed, lastActivity), input).state;

describe("computeEngagement", () => {
  it("is active with a day closed in the last two days, or nothing yet", () => {
    expect(state("2026-03-18", null)).toBe("active");
    expect(state(null, null, { opening: true })).toBe("active");
  });

  it("is not logging when work goes on without a closed day", () => {
    expect(state("2026-03-17", today)).toBe("not_logging");
    expect(state("2026-03-12", "2026-03-19", { opening: true })).toBe("not_logging");
  });

  it("is away after three days without anything, and returning when you open then", () => {
    expect(state("2026-03-17", "2026-03-17")).toBe("away");
    expect(state("2026-03-17", "2026-03-17", { opening: true })).toBe("returning");
  });

  it("offers a restart after a long stretch without closing a day", () => {
    expect(state("2026-03-10", today, { opening: true })).toBe("returning");
  });

  it("does not offer the same restart twice", () => {
    // Restarting ends the absence.
    expect(state("2026-03-17", null, { opening: true, repriseDoneOn: today })).toBe("not_logging");
    expect(state("2026-03-10", null, { repriseDoneOn: "2026-03-19" })).toBe("not_logging");
    // Three days after a restart with nothing done is a new absence.
    expect(state("2026-03-10", null, { opening: true, repriseDoneOn: "2026-03-17" })).toBe(
      "returning",
    );
    expect(state("2026-03-10", today, { opening: true, repriseDoneOn: "2026-03-11" })).toBe(
      "not_logging",
    );
    // A later absence is another one.
    expect(state("2026-03-10", "2026-03-15", { opening: true, repriseDoneOn: "2026-03-11" })).toBe(
      "returning",
    );
  });
});

describe("reminderStep", () => {
  const step = (lastSeen: string) => reminderStep(computeEngagement(facts(null, lastSeen)));

  it("reminds on day 3 and on day 7, then is silent", () => {
    expect(step("2026-03-18")).toBeNull();
    expect(step("2026-03-17")).toBe(3);
    expect(step("2026-03-14")).toBe(3);
    expect(step("2026-03-13")).toBe(7);
    expect(step("2026-03-11")).toBe(7);
    expect(step("2026-03-10")).toBeNull();
    expect(step("2026-02-01")).toBeNull();
  });
});
