import { renderHook, waitFor } from "@testing-library/react";
import { defaultAppSettings } from "../domain/settings";
import { pauseAiProvider, resumeAllAiProviders } from "../lib/ai/gateway";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { resetPastorVerseAutoAttemptsForTesting, usePastorVerse } from "./use-pastor-verse";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock("../lib/storage/factory", () => ({ isTauriRuntime: () => true }));

describe("usePastorVerse and a plan limit", () => {
  beforeEach(() => {
    resetPastorVerseAutoAttemptsForTesting();
    resumeAllAiProviders();
    invoke.mockReset();
    invoke.mockRejectedValue("ai_cli_failed");
  });

  const setup = async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const settings = {
      ...defaultAppSettings(),
      aiEnabled: true,
      aiProvider: "claude" as const,
      aiPastorEnabled: true,
    };
    const mount = () =>
      renderHook(() => usePastorVerse("2026-12-22", settings, repository, vi.fn()));
    return { repository, mount };
  };

  it("asks again the same day when the first call met the limit", async () => {
    const { repository, mount } = await setup();
    invoke.mockRejectedValueOnce("ai_cli_limit_reached");

    const first = mount();
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(first.result.current.result?.warning).toContain("limite de l'abonnement Claude");
    expect(await repository.listAiMessages("pastor_verse")).toEqual([]);
    first.unmount();

    resumeAllAiProviders();
    mount();

    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  });

  it("asks again the same day once the limit has reset", async () => {
    const { mount } = await setup();
    pauseAiProvider("claude", null);

    const first = mount();
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(first.result.current.result?.warning).toContain("Limite Claude atteinte");
    expect(invoke).not.toHaveBeenCalled();
    first.unmount();

    resumeAllAiProviders();
    mount();

    await waitFor(() => expect(invoke).toHaveBeenCalled());
  });
});
