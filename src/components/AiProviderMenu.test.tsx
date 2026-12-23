import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type PropsWithChildren, useState } from "react";
import { AppContext, useAppContext } from "../app/app-context";
import { useCoachPulse } from "../app/use-coach-pulse";
import { resetPastorVerseAutoAttemptsForTesting } from "../app/use-pastor-verse";
import { createEmptyDailyEntry, defaultAppSettings } from "../domain/daily-entry";
import type { AppSettings, DailyEntry } from "../domain/types";
import { CoachPulseService } from "../lib/ai/coach-pulse-service";
import { resumeAllAiProviders } from "../lib/ai/gateway/pause";
import { GatewayAiProvider } from "../lib/ai/structured-provider";
import { getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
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
