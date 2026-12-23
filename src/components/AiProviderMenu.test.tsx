import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type PropsWithChildren, useState } from "react";
import { AppContext, useAppContext } from "../app/app-context";
import { useCoachPulse } from "../app/use-coach-pulse";
import { resetPastorVerseAutoAttemptsForTesting } from "../app/use-pastor-verse";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import type { AppSettings, DailyEntry } from "../domain/types";
import { CoachPulseService } from "../lib/ai/coach-pulse-service";
import { pauseAiProvider, resumeAllAiProviders } from "../lib/ai/gateway/pause";
import { GatewayAiProvider } from "../lib/ai/structured-provider";
import { getTodayDate } from "../lib/date";
import { RescueTimeGoalsService } from "../lib/rescuetime/rescuetime-goals-service";
import { WeeklyObjectivesService } from "../lib/rescuetime/weekly-objectives-service";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { MidWeekReviewPage } from "../pages/MidWeekReviewPage";
import { MonthlyReviewPage } from "../pages/MonthlyReviewPage";
import { TodayPage } from "../pages/TodayPage";
import { renderWithApp } from "../test/test-utils";
import { AiCardHeader, AiFailure } from "./AiProviderMenu";
import { CoachPulsePanel } from "./CoachPulsePanel";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock("../lib/storage/factory", () => ({ isTauriRuntime: () => true }));
const chatCompletion = vi.fn();
vi.mock("../lib/ai/openrouter-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/ai/openrouter-client")>()),
  chatCompletion: (...args: unknown[]) => chatCompletion(...args),
}));

const settingsWith = (patch: Partial<AppSettings> = {}): AppSettings => ({
  ...defaultAppSettings(),
  aiEnabled: true,
  aiApiKey: "cle-inventee",
  ...patch,
});

/** Feeds saved settings back to the screen, as the app does. */
const LiveSettings = ({ initial, children }: PropsWithChildren<{ initial: AppSettings }>) => {
  const app = useAppContext();
  const [settings, setSettings] = useState(initial);
  // Stable, as in the app: a new service would reload the card by itself.
  const [coachService] = useState(() => new CoachPulseService(new GatewayAiProvider()));
  return (
    <AppContext.Provider
      value={{
        ...app,
        settings,
        coachService,
        updateSettings: async (updater) => {
          const next = await app.repository.updateSettings(updater);
          setSettings(next);
          return next;
        },
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

const subscriptionCalls = () => invoke.mock.calls.filter(([command]) => command === "ai_cli_run");

const seeded = async (settings: AppSettings) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.saveSettings(settings);
  return repository;
};

const header = async (settings: AppSettings, contextOverrides = {}) => {
  const repository = await seeded(settings);
  await renderWithApp(
    <LiveSettings initial={settings}>
      <HeaderCard />
    </LiveSettings>,
    { repository, contextOverrides },
  );
  return repository;
};

const HeaderCard = () => {
  const { settings } = useAppContext();
  return (
    <AiCardHeader
      title="Carte"
      settings={settings}
      result={{ source: "ai", message: { model: "vendor/modele" } }}
    />
  );
};

/** The evening card with its real hook: a failed close pulse is not reused, so a reload would call. */
const EveningCard = ({ entry }: { entry: DailyEntry }) => {
  const { settings } = useAppContext();
  const { result, loading, refresh } = useCoachPulse({
    date: entry.date,
    entry,
    stance: "close",
  });
  return (
    <CoachPulsePanel
      title="Coach"
      result={result}
      loading={loading}
      settings={settings}
      autoloadAi
      onRegenerate={() => void refresh({ trigger: "explicit", bypassCache: true })}
      onRetryWith={(provider) => void refresh({ trigger: "explicit", bypassCache: true, provider })}
      decisions={{} as never}
    />
  );
};

/** The Today card, on the pulse the scheduler owns. */
const OpenCard = ({ entry }: { entry: DailyEntry }) => {
  const { settings } = useAppContext();
  const { result, loading, refresh } = useCoachPulse({ date: entry.date, entry, stance: "open" });
  return (
    <CoachPulsePanel
      title="Coach"
      result={result}
      loading={loading}
      settings={settings}
      autoloadAi
      onRegenerate={() => void refresh({ trigger: "explicit", bypassCache: true })}
      onRetryWith={(provider) => void refresh({ trigger: "explicit", bypassCache: true, provider })}
      decisions={{} as never}
    />
  );
};

describe("switching the AI from a card", () => {
  beforeEach(() => {
    resumeAllAiProviders();
    chatCompletion.mockReset().mockRejectedValue(new Error("panne inventee"));
    invoke.mockReset().mockImplementation(async (command: string, args: { provider?: string }) => {
      if (command !== "ai_cli_status") throw "ai_cli_failed";
      return args.provider === "claude"
        ? { installed: true, version: "1", signedIn: true, unsupportedSignIn: false }
        : { installed: false, version: null, signedIn: false, unsupportedSignIn: false };
    });
  });

  it("names who answered and offers the three, with the reason one is not ready", async () => {
    const user = userEvent.setup();
    const repository = await header(settingsWith());

    expect(invoke).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "IA · OpenRouter. Changer d'IA" }));

    expect(screen.getByRole("button", { name: /^OpenRouter/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    expect(screen.getByRole("button", { name: /^ChatGPT/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^ChatGPT/ })).toHaveTextContent(
      "Non installé · envoie à OpenAI",
    );
    expect(
      screen.getByRole("link", { name: "Configurer ChatGPT dans les Paramètres" }),
    ).toHaveAttribute("href", "/parametres?section=ia");

    await user.click(screen.getByRole("button", { name: /^Claude/ }));

    expect((await repository.getSettings()).aiProvider).toBe("claude");
    expect(screen.getByText("Les prochaines demandes iront à Claude.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    // The answer on screen is still the one OpenRouter wrote.
    expect(screen.getByRole("button", { name: "IA · OpenRouter. Changer d'IA" })).toHaveFocus();
    expect(subscriptionCalls()).toEqual([]);
  });

  it("works with the keyboard and gives focus back on Escape", async () => {
    const user = userEvent.setup();
    await header(settingsWith());
    const trigger = screen.getByRole("button", { name: /Changer d'IA/ });

    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.tab();
    expect(screen.getByRole("button", { name: /^OpenRouter/ })).toHaveFocus();
    await user.keyboard("{Escape}");

    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("says so and keeps the list when the choice cannot be saved", async () => {
    const user = userEvent.setup();
    const repository = await seeded(settingsWith());
    vi.spyOn(repository, "updateSettings").mockRejectedValue(new Error("disque plein"));
    await renderWithApp(
      <LiveSettings initial={settingsWith()}>
        <HeaderCard />
      </LiveSettings>,
      { repository },
    );

    await user.click(screen.getByRole("button", { name: /Changer d'IA/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));

    expect(screen.getByText(/n'a pas pu être enregistré/)).toBeInTheDocument();
    expect(screen.getByRole("list")).toBeInTheDocument();
  });

  it.each([
    ["AI off", settingsWith({ aiEnabled: false }), {}],
    ["the work computer", settingsWith(), { deviceProfile: "work" as const }],
  ])("offers no choice with %s", async (_case, settings, overrides) => {
    await header(settings, overrides);

    expect(screen.queryByRole("button", { name: /Changer d'IA/ })).not.toBeInTheDocument();
    expect(screen.getByText("IA · OpenRouter")).toBeInTheDocument();
  });

  it("sends nothing on a switch, then retries once elsewhere without saving that", async () => {
    const user = userEvent.setup();
    const settings = settingsWith();
    const repository = await seeded(settings);
    await renderWithApp(
      <LiveSettings initial={settings}>
        <EveningCard entry={createEmptyDailyEntry(getTodayDate())} />
      </LiveSettings>,
      { repository },
    );
    await screen.findByText(/panne inventee/);
    expect(chatCompletion).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Changer d'IA/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));
    await screen.findByText("Les prochaines demandes iront à Claude.");
    // Time for a reload to start, if the switch wrongly caused one.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(subscriptionCalls()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Réessayer avec …" }));
    const retry = within(screen.getByRole("list"));
    expect(retry.queryByRole("button", { name: /^Claude/ })).not.toBeInTheDocument();
    await user.click(retry.getByRole("button", { name: /^OpenRouter/ }));

    await waitFor(() => expect(chatCompletion).toHaveBeenCalledTimes(2));
    expect(subscriptionCalls()).toEqual([]);
    expect((await repository.getSettings()).aiProvider).toBe("claude");
    // The retry button left while the request ran: focus stayed on the card, not on the page.
    await screen.findByRole("button", { name: "Réessayer avec …" });
    expect(document.activeElement).toHaveClass("coach-card");
  });

  /** On Today, the daily entry writes bookkeeping the context has not seen yet. */
  it("sends nothing when the AI is switched on Today while the verse is still loading", async () => {
    resetPastorVerseAutoAttemptsForTesting();
    const user = userEvent.setup();
    // No OpenRouter key: picking Claude is what makes the AI usable.
    const settings = settingsWith({ aiApiKey: "", aiPulseEnabled: false, aiPastorEnabled: true });
    const repository = await seeded(settings);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const latest = repository.getLatestAiMessage.bind(repository);
    vi.spyOn(repository, "getLatestAiMessage").mockImplementation(
      async (surface, scope, status) => {
        if (surface === "pastor_verse") await gate;
        return latest(surface, scope, status);
      },
    );
    await renderWithApp(
      <LiveSettings initial={settings}>
        <TodayPage />
      </LiveSettings>,
      { repository },
    );
    const coach = await screen.findByRole("button", { name: /Guide local. Changer d'IA/ });
    await repository.updateSettings((current) => ({
      ...current,
      aiPulseFirstOpenAt: { "2026-01-01": "2026-01-01T08:00:00.000Z" },
    }));

    await user.click(coach);
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));
    await screen.findByText("Les prochaines demandes iront à Claude.");
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(subscriptionCalls()).toEqual([]);
    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("sends nothing when the AI is switched while the mid-week page is still loading", async () => {
    const user = userEvent.setup();
    const settings = settingsWith({ aiApiKey: "" });
    const repository = await seeded(settings);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const decisions = repository.getMidWeekDecisions.bind(repository);
    vi.spyOn(repository, "getMidWeekDecisions").mockImplementation(async (week) => {
      await gate;
      return decisions(week);
    });
    await renderWithApp(
      <LiveSettings initial={settings}>
        <MidWeekReviewPage />
      </LiveSettings>,
      { repository, contextOverrides: { calendarDay: "2026-08-05" } },
    );

    await user.click(await screen.findByRole("button", { name: /Changer d'IA/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));
    await screen.findByText("Les prochaines demandes iront à Claude.");
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(subscriptionCalls()).toEqual([]);
  });

  it("keeps the AI chosen at Actualiser when it is switched while that reload runs", async () => {
    const user = userEvent.setup();
    // The button shows with a RescueTime key; RescueTime itself answers nothing.
    const week = {
      weekStartDate: "2026-08-02",
      weekEndDate: "2026-08-08",
      rescuetimeConfigured: true,
    };
    const empty = { ...week, items: [], totalAchievement: 0, score: null };
    vi.spyOn(RescueTimeGoalsService.prototype, "computeGoalsSnapshot").mockResolvedValue(empty);
    vi.spyOn(RescueTimeGoalsService.prototype, "computeProductivityPulse").mockResolvedValue({
      ...week,
      pulse: null,
    });
    vi.spyOn(
      WeeklyObjectivesService.prototype,
      "computeWeeklyObjectivesSnapshot",
    ).mockResolvedValue(empty);
    const settings = settingsWith({ aiApiKey: "", rescuetimeApiKey: "cle-inventee" });
    const repository = await seeded(settings);
    let gate = Promise.resolve();
    const summary = repository.computeWeeklyReviewSummary.bind(repository);
    vi.spyOn(repository, "computeWeeklyReviewSummary").mockImplementation(async (week) => {
      await gate;
      return summary(week);
    });
    await renderWithApp(
      <LiveSettings initial={settings}>
        <MidWeekReviewPage />
      </LiveSettings>,
      { repository, contextOverrides: { calendarDay: "2026-08-05" } },
    );
    await screen.findByRole("button", { name: /Guide local. Changer d'IA/ });
    let release!: () => void;
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await user.click(await screen.findByRole("button", { name: "Actualiser" }));
    await user.click(screen.getByRole("button", { name: /Changer d'IA/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));
    await screen.findByText("Les prochaines demandes iront à Claude.");
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(subscriptionCalls()).toEqual([]);
  });

  it("answers the waiting slot on a retry made after a switch", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${getTodayDate()}T15:00:00`) });
    const user = userEvent.setup();
    invoke.mockImplementation(async (command: string) => {
      if (command !== "ai_cli_status") throw "ai_cli_failed";
      return { installed: true, version: "1", signedIn: true, unsupportedSignIn: false };
    });
    const settings = settingsWith({
      aiProvider: "claude",
      aiPulseEnabled: true,
      aiPulseSlots: [8, 13, 18],
    });
    const repository = await seeded(settings);
    const date = getTodayDate();
    await repository.saveAiMessage({
      id: "morning",
      surface: "coach_pulse",
      scopeKey: date,
      stance: "open",
      kind: "open",
      inputHash: "morning",
      promptVersion: "coach_pulse.v1",
      model: "claude:claude-opus-5-6",
      status: "ok",
      bodyJson: JSON.stringify({ stance: "open", headline: "Matin", read: "Lecture", move: null }),
      bodyText: "Matin",
      deltaClass: null,
      notified: false,
      tokensPrompt: null,
      tokensCompletion: null,
      latencyMs: null,
      createdAt: new Date(`${date}T08:00:00`).toISOString(),
    });
    pauseAiProvider("claude", null);
    await renderWithApp(
      <LiveSettings initial={settings}>
        <OpenCard entry={createEmptyDailyEntry(date)} />
      </LiveSettings>,
      { repository },
    );
    await screen.findByText(/Limite Claude atteinte/);

    await user.click(screen.getByRole("button", { name: /Changer d'IA/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^ChatGPT/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^ChatGPT/ }));
    await screen.findByText("Les prochaines demandes iront à ChatGPT.");
    await user.click(screen.getByRole("button", { name: "Réessayer avec …" }));
    await user.click(within(screen.getByRole("list")).getByRole("button", { name: /^OpenRouter/ }));

    await waitFor(async () =>
      expect(
        (await repository.listAiMessagesForDate(date)).map((message) => message.scopeKey),
      ).toContain(`${date}#13`),
    );
    vi.useRealTimers();
  });

  it("lets the last click win across two cards", async () => {
    const user = userEvent.setup();
    const settings = settingsWith();
    const repository = await seeded(settings);
    const write = repository.updateSettings.bind(repository);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(repository, "updateSettings").mockImplementation(async (updater) => {
      await gate;
      return write(updater);
    });
    await renderWithApp(
      <LiveSettings initial={settings}>
        <HeaderCard />
        <HeaderCard />
      </LiveSettings>,
      { repository },
    );
    const [first, second] = screen.getAllByRole("button", { name: /Changer d'IA/ });

    await user.click(first);
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));
    await user.click(first);
    await user.click(second);
    await user.click(screen.getByRole("button", { name: /^OpenRouter/ }));
    release();

    await screen.findByText("Les prochaines demandes iront à OpenRouter.");
    expect((await repository.getSettings()).aiProvider).toBe("openrouter");
  });

  it("keeps the last choice when a second one is made while the first is saving", async () => {
    const user = userEvent.setup();
    const repository = await seeded(settingsWith());
    const write = repository.updateSettings.bind(repository);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(repository, "updateSettings").mockImplementation(async (updater) => {
      await gate;
      return write(updater);
    });
    await renderWithApp(
      <LiveSettings initial={settingsWith()}>
        <HeaderCard />
      </LiveSettings>,
      { repository },
    );

    await user.click(screen.getByRole("button", { name: /Changer d'IA/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));
    await user.click(screen.getByRole("button", { name: /^OpenRouter/ }));
    release();

    await screen.findByText("Les prochaines demandes iront à OpenRouter.");
    expect((await repository.getSettings()).aiProvider).toBe("openrouter");
  });

  it("says a failure read back from storage failed, and offers the retry", async () => {
    const settings = settingsWith();
    await renderWithApp(
      <div className="coach-card">
        <AiFailure
          settings={settings}
          result={{ source: "fallback" }}
          busy={false}
          onRetry={() => {}}
        />
      </div>,
      { repository: await seeded(settings) },
    );

    expect(screen.getByText(/la dernière demande à l'IA a échoué/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer avec …" })).toBeInTheDocument();
  });

  it("sends nothing when the AI is switched on a review whose summary failed", async () => {
    const user = userEvent.setup();
    const settings = settingsWith();
    const repository = await seeded(settings);
    await renderWithApp(
      <LiveSettings initial={settings}>
        <MonthlyReviewPage />
      </LiveSettings>,
      { repository },
    );
    await screen.findByText(/panne inventee/, undefined, { timeout: 4_000 });
    const calls = chatCompletion.mock.calls.length;

    await user.click(screen.getByRole("button", { name: /Changer d'IA/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Claude/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Claude/ }));
    await screen.findByText("Les prochaines demandes iront à Claude.");
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(chatCompletion).toHaveBeenCalledTimes(calls);
    expect(subscriptionCalls()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Réessayer avec …" }));
    await user.click(within(screen.getByRole("list")).getByRole("button", { name: /^OpenRouter/ }));

    await waitFor(() => expect(chatCompletion.mock.calls.length).toBeGreaterThan(calls));
    expect(subscriptionCalls()).toEqual([]);
    expect((await repository.getSettings()).aiProvider).toBe("claude");
  });
});
