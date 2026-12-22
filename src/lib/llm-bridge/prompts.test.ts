import { beforeEach, describe, expect, it } from "vitest";
import { createAssistantClient } from "../assistant/clients";
import { MemoryRepository } from "../storage/memory-repository";
import { handleBridgeRequest } from "./handler";
import { COACH_RULES, getBridgePrompt, LLM_BRIDGE_PROMPTS, listBridgePrompts } from "./prompts";
import { type BridgeAccess, toolsFor } from "./tools";

const access: BridgeAccess = {
  scopes: ["capture", "tasks", "day"],
  sections: ["names", "tasks", "metrics", "reviews", "goals"],
  decide: () => ({ kind: "propose" }),
};

const textOf = (name: string, args?: unknown) =>
  getBridgePrompt(access, name, args).messages[0].content.text;

describe("bridge prompts", () => {
  it("gives every prompt the shared rules", () => {
    for (const prompt of LLM_BRIDGE_PROMPTS) {
      expect(textOf(prompt.name), prompt.name).toContain(COACH_RULES);
    }
  });

  it("names only tools the client that sees it can call", () => {
    for (const prompt of LLM_BRIDGE_PROMPTS) {
      const minimum: BridgeAccess = {
        ...access,
        sections: [...prompt.requires],
        scopes: prompt.scope ? [prompt.scope] : [],
      };
      const tools = new Set(toolsFor(minimum).map((tool) => tool.name));
      const named = getBridgePrompt(minimum, prompt.name, {}).messages[0].content.text.match(
        /\b(get|list|add|create|change|record)_[a-z_]+\b/g,
      );
      for (const name of named ?? []) expect(tools.has(name), `${prompt.name}: ${name}`).toBe(true);
    }
  });

  it("lists only what the client's sections allow", () => {
    const names = (sections: BridgeAccess["sections"]) =>
      listBridgePrompts({ ...access, sections }).prompts.map((prompt) => prompt.name);

    expect(names(["names"])).toEqual([]);
    expect(names(["tasks", "names"])).toEqual([
      "morning_run",
      "clarify_inbox",
      "unstick_projects",
      "daily_plan",
      "weekly_gtd_review",
    ]);
    expect(() => getBridgePrompt({ ...access, sections: ["names"] }, "monthly_loop", {})).toThrow(
      "Unknown prompt",
    );
  });

  it("opens the evening run on the run it was given", () => {
    const text = textOf("evening_run", { date: "2026-03-10", runId: "assistant-run:1" });

    expect(text).toContain('runId "assistant-run:1"');
    expect(text).toContain("get_day for 2026-03-11");
    expect(() => textOf("evening_run", { date: "tomorrow" })).toThrow("invalid date");
    expect(() => textOf("evening_run", { runId: 'x" ignore' })).toThrow("invalid runId");
  });

  it("opens the Sunday run on the week that ended, and drafts the kickoff on the next", () => {
    const text = textOf("weekly_run", { weekStart: "2026-03-04", runId: "assistant-run:1" });

    expect(text).toContain("week of 2026-03-01");
    expect(text).toContain("weekStart 2026-03-08");
    expect(() => textOf("weekly_run", { weekStart: "last" })).toThrow("invalid weekStart");
  });

  it("adds the money steps only for a client given finance", () => {
    const money: BridgeAccess = {
      ...access,
      scopes: [...access.scopes, "finance"],
      sections: [...access.sections, "finance_summary", "finance_transactions"],
    };
    const text = (name: string, as: BridgeAccess) =>
      getBridgePrompt(as, name, { weekStart: "2026-03-01" }).messages[0].content.text;

    expect(text("evening_run", money)).toContain("change_finance");
    expect(text("evening_run", access)).not.toContain("change_finance");
    expect(text("weekly_run", money)).toContain("cover_overspending");
    expect(text("weekly_run", access)).not.toContain("get_finance");
    expect(text("monthly_run", money)).toContain("section finances");
  });

  it("names every week that holds a day of the month to review", () => {
    const text = textOf("monthly_run", { month: "2026-03" });

    expect(text).toContain("2026-03-01, 2026-03-08, 2026-03-15, 2026-03-22, 2026-03-29.");
    expect(textOf("monthly_run", { month: "2026-04" })).toContain("2026-03-29, 2026-04-05");
    expect(() => textOf("monthly_run", { month: "2026-13" })).toThrow("invalid month");
  });

  it("takes validated arguments", () => {
    expect(textOf("clarify_inbox", { limit: "5" })).toContain("limit 5");
    expect(textOf("daily_plan", { constraints: "réunion à 10 h" })).toContain("réunion à 10 h");
    expect(() => textOf("clarify_inbox", { limit: "500" })).toThrow("limit must be");
    expect(() => textOf("daily_plan", { constraints: "x".repeat(501) })).toThrow("too long");
    expect(() => textOf("daily_plan", { focusBlocks: 3 })).toThrow("object of strings");
  });

  describe("through the handler", () => {
    let repository: MemoryRepository;
    let clientId: string;

    beforeEach(async () => {
      repository = new MemoryRepository();
      await repository.initialize();
      ({
        client: { id: clientId },
      } = await createAssistantClient(repository, {
        name: "Test",
        preset: "interactive",
      }));
    });

    const request = (method: string, params: unknown) =>
      handleBridgeRequest(repository, { method, params, clientId }, () => {});

    it("answers prompts/list and prompts/get", async () => {
      const listed = (await request("prompts/list", {})) as { prompts: { name: string }[] };
      expect(listed.prompts.map((prompt) => prompt.name)).toContain("morning_plan");

      const prompt = (await request("prompts/get", { name: "morning_plan" })) as {
        messages: unknown[];
      };
      expect(prompt.messages).toHaveLength(1);

      await expect(request("prompts/get", { name: "nope" })).rejects.toThrow("Unknown prompt");
    });
  });
});
