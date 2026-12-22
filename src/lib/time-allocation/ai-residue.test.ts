import { describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../../domain/settings";
import { buildDayProposal } from "../../domain/time-allocation/engine";
import { dayInput, PROJECTS, rows } from "../../domain/time-allocation/test-fixtures";
import type { AppSettings } from "../../domain/types";
import { askAiResidue, isAiResidueAllowed, type ResidueChat } from "./ai-residue";
import { redactText } from "./redact";

const allowed: AppSettings = {
  ...defaultAppSettings(),
  aiEnabled: true,
  aiApiKey: "sk-test",
  timeAllocationAiEnabled: true,
};

const proposal = buildDayProposal(
  dayInput({
    today: "2026-11-12",
    rows: [
      ...rows("09:00", 1, "Slack", "Sam Example (DM) - Example Co - Slack"),
      // Unmarked conversations and messaging apps may name people too.
      ...rows("09:05", 1, "Slack", "Slack | Robin Sample | Example Co"),
      ...rows("10:00", 1, "WhatsApp", "Jordan Placeholder"),
      ...rows(
        "10:05",
        1,
        "docs.google.com",
        "Invoice 12345678 for sam@example.test https://docs.google.com/d/1AbCdEf123456789xyz/edit?usp=sharing",
      ),
    ],
  }),
);

const reply = (suggestions: unknown) =>
  vi.fn<ResidueChat>(async () => ({
    text: JSON.stringify({ suggestions }),
    usage: { tokensPrompt: 1, tokensCompletion: 1 },
    finishReasons: [],
    model: "test-model",
    tokenCap: null,
  }));

describe("redaction", () => {
  it("removes emails, URL ids and queries, long numbers, tokens, home paths and mentions", () => {
    expect(
      redactText(
        "sam@example.test https://user:pw@example.test/a/12345/b?token=abc#frag /Users/sam/code 514-555-1234 98765432 ghp_abcdefgh1234567890 ping @sam",
      ),
    ).toBe(
      "[email] https://example.test/a/[id]/b /Users/[user]/code [tel] [num] [token] ping [personne]",
    );
    expect(redactText("Fix login · Pull Request #12 · demo-org/atlas-app")).toBe(
      "Fix login · Pull Request #12 · demo-org/atlas-app",
    );
  });
});

describe("AI residue", () => {
  it("is off unless every gate is open", async () => {
    expect(isAiResidueAllowed(defaultAppSettings())).toBe(false);
    for (const blocked of [
      { timeAllocationAiEnabled: false },
      { aiEnabled: false },
      { aiApiKey: "" },
      { aiPayloadScope: "metrics" as const },
    ]) {
      const chat = reply([]);
      await expect(
        askAiResidue({ ...allowed, ...blocked }, proposal, PROJECTS, chat),
      ).resolves.toEqual({});
      expect(chat).not.toHaveBeenCalled();
    }
  });

  it("sends only redacted unattributed runs and keeps validated answers", async () => {
    const chat = reply([
      { id: "r1", projectId: "p-atlas" },
      { id: "r2", projectId: "p-unknown" },
      { id: "r9", projectId: "p-atlas" },
    ]);
    const result = await askAiResidue(allowed, proposal, PROJECTS, chat);

    const payload = chat.mock.calls[0][0].user as string;
    expect(payload).toContain("[conversation privée]");
    expect(payload).not.toMatch(
      /Sam Example|Robin|Jordan|sam@example|12345678|usp=sharing|1AbCdEf/i,
    );
    expect(payload).toContain("[email]");

    expect(Object.keys(result)).toEqual(proposal.review[0].slotStarts);
    expect(Object.values(result)[0]).toEqual({ projectId: "p-atlas", ignore: false });
  });

  it("sends nothing that was read in a private title, links included", async () => {
    const chat = reply([]);
    const privateProposal = buildDayProposal(
      dayInput({
        today: "2026-11-12",
        rows: rows(
          "09:00",
          2,
          "Slack",
          "Sam Example (DM) - https://github.com/private-org/secret-client123456 - Slack",
        ),
      }),
    );
    await askAiResidue(allowed, privateProposal, PROJECTS, chat);

    const payload = chat.mock.calls[0][0].user as string;
    expect(payload).not.toMatch(/Sam Example|private-org|secret-client|github/i);
    expect(JSON.parse(payload).items[0].screen[0]).toMatchObject({
      app: "slack",
      domain: null,
      repo: null,
      file: null,
      channel: null,
    });
  });

  it("rejects an unreadable answer without echoing it", async () => {
    const chat = vi.fn<ResidueChat>(async () => ({
      text: "not json: Sam Example",
      usage: { tokensPrompt: 0, tokensCompletion: 0 },
      finishReasons: [],
      model: "test-model",
      tokenCap: null,
    }));
    await expect(askAiResidue(allowed, proposal, PROJECTS, chat)).rejects.toThrow(
      "time_allocation_ai_invalid_response",
    );
  });
});
