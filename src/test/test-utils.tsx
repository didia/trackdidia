import { act, render } from "@testing-library/react";
import { StrictMode, useEffect, useState, type PropsWithChildren, type ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { AppContext, type AppContextValue } from "../app/app-context";
import { inertSyncController } from "../app/use-multi-device-sync";
import { inertHealthSyncContext } from "../app/use-health-sync";
import { defaultAppSettings } from "../domain/daily-entry";
import { CoachPulseService } from "../lib/ai/coach-pulse-service";
import type { AiProvider } from "../lib/ai/provider";
import { getTodayDate } from "../lib/date";
import { buildPomodoroSessionDetails, buildPomodoroState } from "../lib/pomodoro/engine";
import { MemoryRepository } from "../lib/storage/memory-repository";

class FakeProvider implements AiProvider {
  async generateStructured() {
    return {
      text: JSON.stringify({
        stance: "open",
        headline: "Message test",
        read: "Lecture test",
        move: null,
      }),
      model: "test",
      usage: { tokensPrompt: 0, tokensCompletion: 0, latencyMs: 0 },
    };
  }
}

interface RenderOptions {
  repository?: MemoryRepository;
  route?: string;
  contextOverrides?: Partial<AppContextValue>;
  /** Wraps the tree in `React.StrictMode` to exercise the dev-only double-effect-invoke behavior. */
  strictMode?: boolean;
}

export const renderWithApp = async (ui: ReactElement, options: RenderOptions = {}) => {
  const repository = options.repository ?? new MemoryRepository();
  await repository.initialize();

  const initialPulseRevision = options.contextOverrides?.pulseRevision ?? 0;
  let setPulseRevisionState: (value: number) => void = () => undefined;
  const contextBase: Omit<AppContextValue, "pulseRevision"> = {
    repository,
    settings: defaultAppSettings(),
    deviceProfile: "personal",
    updateSettings: (updater) => repository.updateSettings(updater),
    coachService: new CoachPulseService(new FakeProvider()),
    browserPreview: true,
    debugEnabled: false,
    setDebugEnabled: () => undefined,
    pomodoro: {
      state: buildPomodoroState([], []),
      sessions: buildPomodoroSessionDetails([], []),
      taskSummaries: [],
      taskOptions: [],
      currentTask: null,
      currentActivityLabel: null,
      preferredTask: null,
      preferredActivityLabel: null,
      loading: false,
      reloadError: null,
      reload: async () => undefined,
      startPomodoro: async () => undefined,
      focusOnTask: async () => undefined,
      pauseCurrent: async () => undefined,
      resumeCurrent: async () => undefined,
      skipBreak: async () => undefined,
      completeCurrentTask: async () => undefined,
      completeNow: async () => undefined,
      cancelCurrent: async () => undefined,
      switchTask: async () => undefined,
    },
    calendarDay: getTodayDate(),
    llmBridgeStatus: { state: "off" },
    retryLlmBridge: () => undefined,
    sync: inertSyncController,
    ...inertHealthSyncContext,
    ...options.contextOverrides,
  };

  const Wrapper = ({ children }: PropsWithChildren) => {
    const [pulseRevision, setPulseRevision] = useState(initialPulseRevision);
    useEffect(() => {
      setPulseRevisionState = setPulseRevision;
    });

    const contextValue: AppContextValue = {
      ...contextBase,
      pulseRevision,
    };

    const tree = (
      <MemoryRouter
        initialEntries={[options.route ?? "/"]}
        future={{ v7_relativeSplatPath: true, v7_startTransition: true }}
      >
        <AppContext.Provider value={contextValue}>{children}</AppContext.Provider>
      </MemoryRouter>
    );

    return options.strictMode ? <StrictMode>{tree}</StrictMode> : tree;
  };

  let rendered!: ReturnType<typeof render>;

  await act(async () => {
    rendered = render(ui, { wrapper: Wrapper });
  });

  return {
    repository,
    setPulseRevision: (value: number) => {
      act(() => {
        setPulseRevisionState(value);
      });
    },
    ...rendered,
  };
};
