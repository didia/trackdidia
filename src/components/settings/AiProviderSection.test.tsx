import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { useState } from "react";
import { defaultAppSettings } from "../../domain/settings";
import type { AppSettings } from "../../domain/types";
import { resumeAllAiProviders } from "../../lib/ai/gateway";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { SettingsPage } from "../../pages/SettingsPage";
import { renderWithApp } from "../../test/test-utils";
import { AppContext, useAppContext } from "../../app/app-context";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));
const isTauriRuntime = vi.fn(() => true);
vi.mock("../../lib/storage/factory", () => ({ isTauriRuntime: () => isTauriRuntime() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const ready = { installed: true, version: "2", signedIn: true, unsupportedSignIn: false };

/** The page with settings that change when it saves them, as in the app. */
const LiveSettings = () => {
  const context = useAppContext();
  const [settings, setSettings] = useState(context.settings);
  return (
    <AppContext.Provider
      value={{
        ...context,
        settings,
        updateSettings: async (updater) => {
          const saved = await context.repository.updateSettings(updater);
          setSettings(saved);
          return saved;
        },
      }}
    >
      <SettingsPage />
    </AppContext.Provider>
  );
};

const open = async (
  overrides: Partial<AppSettings> = {},
  repository: MemoryRepository = new MemoryRepository(),
) => {
  await repository.initialize();
  const settings = {
    ...defaultAppSettings(),
    aiEnabled: true,
    aiApiKey: "test-key",
    aiModel: "vendor/kept-model",
    ...overrides,
  };
  await repository.saveSettings(settings);
  await renderWithApp(<LiveSettings />, {
    repository,
    route: "/parametres?section=ia",
    contextOverrides: { settings },
  });
  return repository;
};

const claudeChoice = () => screen.getByRole("radio", { name: "Claude (ton abonnement)" });
const openrouterChoice = () => screen.getByRole("radio", { name: "OpenRouter (clé API)" });
/** Other settings sections have their own native commands. */
const calls = () =>
  invoke.mock.calls.map((call) => String(call[0])).filter((name) => name.startsWith("ai_cli_"));

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) =>
    command === "ai_cli_status"
      ? ready
      : { text: '{"ok":true}', model: "claude-opus-5-6", tokensPrompt: 1, tokensCompletion: 1 },
  );
  isTauriRuntime.mockReturnValue(true);
  resumeAllAiProviders();
});

describe("AI provider switch", () => {
  it("saves the choice at once, alone, and keeps every other field", async () => {
    const user = userEvent.setup();
    const repository = await open();

    // An edit that has not been saved.
    await user.clear(screen.getByLabelText("Modèle OpenRouter"));
    await user.type(screen.getByLabelText("Modèle OpenRouter"), "vendor/unsaved");
    await user.click(claudeChoice());

    await waitFor(async () => expect((await repository.getSettings()).aiProvider).toBe("claude"));
    expect(await repository.getSettings()).toMatchObject({
      aiModel: "vendor/kept-model",
      aiApiKey: "test-key",
    });
    expect(screen.queryByLabelText("Modèle OpenRouter")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Clé API OpenRouter")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Jetons max de réponse IA")).not.toBeInTheDocument();

    await user.click(openrouterChoice());
    expect(screen.getByLabelText("Modèle OpenRouter")).toHaveValue("vendor/unsaved");
    // Switching alone calls no model.
    expect(calls()).not.toContain("ai_cli_run");
  });

  it("shows the saved choice again when the new one cannot be saved", async () => {
    const user = userEvent.setup();
    const repository = await open();
    vi.spyOn(repository, "updateSettings").mockRejectedValue(new Error("disk full"));

    await user.click(claudeChoice());

    expect(await screen.findByRole("alert")).toHaveTextContent("Le précédent reste actif");
    expect(openrouterChoice()).toBeChecked();
    expect(screen.getByLabelText("Modèle OpenRouter")).toHaveValue("vendor/kept-model");
  });

  it("resets and saves only what is shown, so the other provider keeps its fields", async () => {
    const user = userEvent.setup();
    const repository = await open({ aiProvider: "claude", aiClaudeModel: "claude-sonnet-5-6" });

    await user.click(screen.getByRole("button", { name: "Réinitialiser" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer les paramètres" }));

    await waitFor(async () =>
      expect((await repository.getSettings()).aiClaudeModel).toBe("claude-opus-5-6"),
    );
    expect(await repository.getSettings()).toMatchObject({
      aiApiKey: "test-key",
      aiModel: "vendor/kept-model",
    });
  });

  it("can test OpenRouter while a Claude model reset is left unsaved", async () => {
    const user = userEvent.setup();
    await open({ aiProvider: "claude", aiClaudeModel: "claude-sonnet-5-6" });

    await user.click(screen.getByRole("button", { name: "Réinitialiser" }));
    await user.click(openrouterChoice());

    await waitFor(() => expect(screen.getByRole("button", { name: "Tester" })).toBeEnabled());
  });

  it("remembers Claude's model", async () => {
    const user = userEvent.setup();
    const repository = await open({ aiProvider: "claude" });

    await user.selectOptions(screen.getByLabelText("Modèle Claude"), "claude-sonnet-5-6");

    await waitFor(async () =>
      expect((await repository.getSettings()).aiClaudeModel).toBe("claude-sonnet-5-6"),
    );
  });

  it("tests the chosen provider only when asked", async () => {
    const user = userEvent.setup();
    await open({ aiProvider: "claude" });
    const button = screen.getByRole("button", { name: "Tester" });
    await waitFor(() => expect(button).toBeEnabled());
    expect(calls()).toEqual(["ai_cli_status"]);

    await user.click(button);

    expect(await screen.findByText(/Réponse reçue de claude:claude-opus-5-6/)).toBeInTheDocument();
    expect(calls()).toEqual(["ai_cli_status", "ai_cli_run"]);
  });

  it("shows why a test failed", async () => {
    const user = userEvent.setup();
    invoke.mockImplementation(async (command: string) => {
      if (command === "ai_cli_status") return ready;
      throw "ai_cli_signed_out";
    });
    await open({ aiProvider: "claude" });
    const button = screen.getByRole("button", { name: "Tester" });
    await waitFor(() => expect(button).toBeEnabled());

    await user.click(button);

    expect(await screen.findByText(/Claude n'est pas connecté/)).toBeInTheDocument();
  });

  it.each([
    [{ installed: false, signedIn: false }, "Non installé"],
    [{ signedIn: false }, "Non connecté"],
    [{ signedIn: false, unsupportedSignIn: true }, "Connexion non prise en charge"],
  ])("shows Claude's state %o", async (status, label) => {
    invoke.mockResolvedValue({ ...ready, ...status });
    await open({ aiProvider: "claude" });

    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tester" })).toBeDisabled();
  });

  it("says when the OpenRouter key is missing", async () => {
    await open({ aiApiKey: "" });
    expect(screen.getByText("Clé manquante")).toBeInTheDocument();
  });

  it("is desktop only in the browser preview", async () => {
    isTauriRuntime.mockReturnValue(false);
    await open({ aiProvider: "claude" });

    expect(screen.getByText("Application de bureau seulement")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Vérifier à nouveau" })).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is not offered on the work profile", async () => {
    await renderWithApp(<SettingsPage />, {
      route: "/parametres",
      contextOverrides: { deviceProfile: "work" },
    });

    expect(
      screen.queryByRole("radio", { name: "Claude (ton abonnement)" }),
    ).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("ai_cli_status", expect.anything());
  });
});
