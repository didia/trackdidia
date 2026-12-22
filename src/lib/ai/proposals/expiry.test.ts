import { describe, expect, it } from "vitest";
import type { AiProposal, AiProposalType } from "../../../domain/types";
import { addDays } from "../../date";
import {
  type ExpiryMessage,
  type ProposalExpiryContext,
  proposalExpiry,
  proposalLastDay,
  selectExpiredProposalIds,
} from "./expiry";

const at = (date: string, time = "10:00") => new Date(`${date}T${time}:00`).toISOString();

const proposal = (
  type: AiProposalType,
  payload: Record<string, unknown> = {},
  overrides: Partial<AiProposal> = {},
): AiProposal => ({
  id: `p-${type}`,
  messageId: "m1",
  type,
  payloadJson: JSON.stringify(payload),
  status: "pending",
  appliedEntityId: null,
  decidedAt: null,
  createdAt: at("2026-03-04"),
  ...overrides,
});

const message = (
  scopeKey: string,
  surface: ExpiryMessage["surface"] = "coach_pulse",
  overrides: Partial<ExpiryMessage> = {},
): ExpiryMessage => ({
  scopeKey,
  surface,
  createdAt: at("2026-03-04"),
  status: "ok",
  ...overrides,
});

const openContext: ProposalExpiryContext = {
  activeTaskIds: new Set(["task:1"]),
  closedWeeks: new Set(),
  closedMonths: new Set(),
};

describe("proposalLastDay", () => {
  it.each([
    ["intention_draft", "2026-03-04", "2026-03-04"],
    ["tomorrow_focus_draft", "2026-03-04#close", "2026-03-05"],
    ["commitment", "2026-03-04#midday-12", "2026-03-05"],
  ] as const)("%s from the message day", (type, scopeKey, lastDay) => {
    expect(proposalLastDay(proposal(type), message(scopeKey))).toBe(lastDay);
  });

  it("counts seven days for a GTD action and fourteen for a memory", () => {
    expect(proposalLastDay(proposal("gtd_action"), message("2026-03-01", "weekly_synthesis"))).toBe(
      "2026-03-11",
    );
    expect(proposalLastDay(proposal("memory"), message("2026-03-04"))).toBe("2026-03-18");
  });

  it("ends a weekly objective with the week it targets", () => {
    // Week of Sunday 2026-03-01 reviewed; the objective targets 03-08 .. 03-14.
    expect(
      proposalLastDay(proposal("weekly_objective"), message("2026-03-01", "weekly_synthesis")),
    ).toBe("2026-03-14");
    // Without a message the creation week is used, never an earlier one.
    expect(proposalLastDay(proposal("weekly_objective"), null)).toBe("2026-03-14");
  });

  it("keeps a draft asked for late until the day after it was created", () => {
    const late = proposal(
      "review_section_draft",
      { sectionKey: "bilan", text: "x" },
      { createdAt: at("2026-06-10") },
    );
    expect(proposalLastDay(late, message("2026-02", "monthly_synthesis"))).toBe("2026-06-11");
  });

  it("counts review drafts and goal evaluations from the end of their period", () => {
    const draft = proposal(
      "review_section_draft",
      { sectionKey: "bilan", text: "x" },
      { createdAt: at("2026-03-02") },
    );
    expect(proposalLastDay(draft, message("2026-03-01", "weekly_synthesis"))).toBe("2026-03-21");
    expect(proposalLastDay(draft, message("2026-02", "monthly_synthesis"))).toBe("2026-03-14");
    expect(proposalLastDay(draft, null)).toBeNull();
    expect(
      proposalLastDay(
        proposal(
          "goal_evaluation",
          { goalId: "g", monthKey: "2026-02", score: 1 },
          { createdAt: at("2026-03-02") },
        ),
        message("2026-02", "monthly_synthesis"),
      ),
    ).toBe("2026-03-14");
  });
});

describe("proposalExpiry across local midnight and daylight saving", () => {
  it("keeps the suggestion until 23:59 of its last day and drops it at 00:00", () => {
    const item = proposal("intention_draft");
    const scope = message("2026-03-04");
    expect(proposalExpiry(item, scope, "2026-03-04").expired).toBe(false);
    expect(proposalExpiry(item, scope, "2026-03-05").expired).toBe(true);
  });

  it.each(["gtd_action", "memory"] as const)(
    "counts %s from the local day it was created, at 00:00 and 23:59",
    (type) => {
      const days = type === "gtd_action" ? 7 : 14;
      for (const time of ["00:00", "23:59"]) {
        const item = proposal(type, {}, { createdAt: at("2026-03-04", time) });
        expect(proposalLastDay(item, message("2026-03-04"))).toBe(addDays("2026-03-04", days));
      }
    },
  );

  it("stays a whole number of days across both clock changes", () => {
    // America/Toronto: 2026-03-08 springs forward, 2026-11-01 falls back.
    expect(proposalLastDay(proposal("tomorrow_focus_draft"), message("2026-03-07"))).toBe(
      "2026-03-08",
    );
    expect(proposalLastDay(proposal("tomorrow_focus_draft"), message("2026-10-31"))).toBe(
      "2026-11-01",
    );
    expect(
      proposalLastDay(
        proposal("memory", {}, { createdAt: at("2026-10-25", "23:30") }),
        message("2026-10-25"),
      ),
    ).toBe("2026-11-08");
  });
});

describe("selectExpiredProposalIds", () => {
  it("never expires a decided row and changes nothing the second time", () => {
    const rows = [
      {
        proposal: proposal("intention_draft", {}, { id: "a", status: "accepted" }),
        message: message("2026-03-04"),
      },
      {
        proposal: proposal("intention_draft", {}, { id: "b", status: "expired" }),
        message: message("2026-03-04"),
      },
    ];
    expect(selectExpiredProposalIds(rows, "2027-01-01", openContext)).toEqual([]);
  });

  it("ends a GTD action when its task is no longer active", () => {
    const rows = [
      {
        proposal: proposal("gtd_action", { taskId: "task:2", action: "drop", reason: "r" }),
        message: message("2026-03-01", "weekly_synthesis"),
      },
    ];
    expect(selectExpiredProposalIds(rows, "2026-03-04", openContext)).toEqual(["p-gtd_action"]);
  });

  it("ends a review draft when its review closes", () => {
    const rows = [
      {
        proposal: proposal("review_section_draft", { sectionKey: "bilan", text: "x" }),
        message: message("2026-03-01", "weekly_synthesis"),
      },
    ];
    expect(selectExpiredProposalIds(rows, "2026-03-04", openContext)).toEqual([]);
    expect(
      selectExpiredProposalIds(rows, "2026-03-04", {
        ...openContext,
        closedWeeks: new Set(["2026-03-01"]),
      }),
    ).toEqual(["p-review_section_draft"]);
    // A closed month with the same key does not end a weekly draft.
    expect(
      selectExpiredProposalIds(rows, "2026-03-04", {
        ...openContext,
        closedMonths: new Set(["2026-03-01"]),
      }),
    ).toEqual([]);
  });

  it("replaces older drafts of the same surface and period, but never memories", () => {
    const older = message("2026-03-04", "coach_pulse", { createdAt: at("2026-03-04", "08:00") });
    const newer = message("2026-03-04#midday-12", "coach_pulse", {
      createdAt: at("2026-03-04", "12:00"),
    });
    const rows = [
      {
        proposal: proposal("intention_draft", { text: "a" }, { id: "old", messageId: "m-old" }),
        message: older,
      },
      {
        proposal: proposal("memory", {}, { id: "old-memory", messageId: "m-old" }),
        message: older,
      },
      {
        proposal: proposal(
          "intention_draft",
          { text: "b" },
          { id: "new", messageId: "m-new", status: "accepted" },
        ),
        message: newer,
      },
      {
        proposal: proposal("memory", {}, { id: "new-memory", messageId: "m-new" }),
        message: newer,
      },
    ];
    expect(selectExpiredProposalIds(rows, "2026-03-04", openContext)).toEqual(["old"]);
  });

  it("ignores a fallback from a failed call", () => {
    const rows = [
      {
        proposal: proposal(
          "review_section_draft",
          { sectionKey: "bilan", text: "a" },
          {
            id: "good",
            messageId: "m-good",
          },
        ),
        message: message("2026-03", "monthly_synthesis", { createdAt: at("2026-03-04", "08:00") }),
      },
      {
        proposal: proposal(
          "review_section_draft",
          { sectionKey: "bilan", text: "b" },
          {
            id: "local",
            messageId: "m-fallback",
          },
        ),
        message: message("2026-03", "monthly_synthesis", {
          createdAt: at("2026-03-04", "12:00"),
          status: "fallback",
        }),
      },
    ];
    expect(selectExpiredProposalIds(rows, "2026-03-04", openContext)).toEqual([]);
  });

  it("ignores an unsuccessful newer message", () => {
    const rows = [
      {
        proposal: proposal("intention_draft", { text: "a" }, { id: "old", messageId: "m-old" }),
        message: message("2026-03-04", "coach_pulse", { createdAt: at("2026-03-04", "08:00") }),
      },
      {
        proposal: proposal(
          "intention_draft",
          { text: "b" },
          { id: "new", messageId: "m-new", status: "dismissed" },
        ),
        message: message("2026-03-04", "coach_pulse", {
          createdAt: at("2026-03-04", "12:00"),
          status: "error",
        }),
      },
    ];
    expect(selectExpiredProposalIds(rows, "2026-03-04", openContext)).toEqual([]);
  });
});
