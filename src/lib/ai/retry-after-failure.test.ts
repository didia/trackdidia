// @vitest-environment node
/**
 * A failed attempt is stored. Retrying with the same inputs must still be saved on desktop, where
 * `ai_messages` is append-only.
 */
import { defaultAppSettings } from "../../domain/settings";
import { createNodeSqliteDatabase } from "../../test/mocks/node-sqlite-database";
import { MemoryRepository } from "../storage/memory-repository";
import type { AppRepository } from "../storage/repository";
import { TauriSqliteRepository } from "../storage/tauri-sqlite-repository";
import { GoalPacingService } from "./goal-pacing-service";
import { MonthlySynthesisService } from "./monthly-synthesis-service";
import type { AiProvider } from "./provider";

const factories: [string, () => Promise<AppRepository>][] = [
  ["memory", async () => new MemoryRepository()],
  [
    "SQLite",
    async () =>
      new TauriSqliteRepository("sqlite::memory:", async () => createNodeSqliteDatabase()),
  ],
];

const settings = { ...defaultAppSettings(), aiEnabled: true, aiApiKey: "test-key" };

/** An invented month with nothing in it. */
const month = {
  monthKey: "2026-04",
  summary: {
    monthKey: "2026-04",
    monthStartDate: "2026-04-01",
    monthEndDate: "2026-04-30",
    daysTracked: 0,
    weeksCovered: 0,
    weeklyReviewsCompleted: 0,
    sleepAverage: null,
    trcRate: null,
    screenTimeTotalMinutes: 0,
    pomodorisTotal: 0,
    disciplineAverage: null,
    tasksCompletionRate: null,
    weeklyScoreAverage: null,
    weeks: [],
  },
  review: null,
  goalSnapshots: [],
};

const services = {
  goal_pacing: (provider: AiProvider, repository: AppRepository) =>
    new GoalPacingService(provider).buildPacing(repository, {
      year: 2026,
      settings,
      snapshotInputs: {
        year: 2026,
        asOfDate: "2026-04-15",
        evaluationMonthKey: "2026-04",
        goalSnapshots: [],
      },
      bypassCache: true,
      trigger: "explicit",
    }),
  monthly_synthesis: (provider: AiProvider, repository: AppRepository) =>
    new MonthlySynthesisService(provider).buildSynthesis(repository, {
      monthKey: "2026-04",
      settings,
      snapshotInputs: month as never,
      bypassCache: true,
      trigger: "explicit",
    }),
};

describe.each(factories)("retrying after a failure (%s)", (_name, factory) => {
  it.each(["goal_pacing", "monthly_synthesis"] as const)("saves a new %s", async (surface) => {
    const repository = await factory();
    await repository.initialize();
    const refused: AiProvider = {
      generateStructured: async () => {
        throw new Error("refused");
      },
    };
    const unreadable: AiProvider = {
      generateStructured: async () => ({
        text: "not json",
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      }),
    };

    const failed = await services[surface](refused, repository);
    const retried = await services[surface](unreadable, repository);

    expect(retried.message.id).not.toBe(failed.message.id);
    expect(await repository.listAiMessages(surface)).toHaveLength(2);
  });

  it("keeps one set of pending monthly drafts across attempts, and a success's", async () => {
    const repository = await factory();
    await repository.initialize();
    const failing: AiProvider = {
      generateStructured: async () => {
        throw new Error("refused");
      },
    };
    const working: AiProvider = {
      generateStructured: async () => ({
        text: JSON.stringify({
          headline: "Mois invente",
          weekPattern: "Signal",
          sectionDrafts: { bilan: "Brouillon" },
          goalEvaluationDrafts: [],
        }),
        model: "test-model",
        usage: { tokensPrompt: 1, tokensCompletion: 1, latencyMs: 1 },
      }),
    };
    const pending = async () =>
      (await repository.listAiProposalsSince("2000-01-01")).filter(
        (proposal) => proposal.status === "pending",
      );
    const build = (provider: AiProvider) => services.monthly_synthesis(provider, repository);

    await build(failing);
    const drafts = (await pending()).length;
    expect(drafts).toBeGreaterThan(0);
    await build(failing);
    expect(await pending()).toHaveLength(drafts);

    const success = await build(working);
    expect(success.source).toBe("ai");
    const kept = (await pending()).map((proposal) => proposal.id).sort();
    expect(kept).toEqual(success.proposals.map((proposal) => proposal.id).sort());

    await build(failing);
    expect((await pending()).map((proposal) => proposal.id).sort()).toEqual(kept);
  });
});
