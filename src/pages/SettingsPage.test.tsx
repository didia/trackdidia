import { open } from "@tauri-apps/plugin-dialog";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { defaultAppSettings } from "../domain/daily-entry";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { SettingsPage } from "./SettingsPage";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

describe("SettingsPage AI payload preview", () => {
  it("hides the debug payload preview when debug mode is off", async () => {
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=avance",
      contextOverrides: { debugEnabled: false },
    });

    expect(screen.queryByText("Aperçu des données envoyées à l'IA")).not.toBeInTheDocument();
  });

  it("shows validation feedback for invalid pulse slot hours on blur", async () => {
    const user = userEvent.setup();
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=ia",
      contextOverrides: { debugEnabled: false },
    });

    const input = screen.getByPlaceholderText("5, 13, 20");
    await user.clear(input);
    await user.type(input, "5, 13");
    await user.tab();

    expect(
      screen.getByText("Entre exactement trois heures locales (open, steer, wind_down)."),
    ).toBeInTheDocument();
  });

  it("renders the three scoped payload previews when debug mode is on, redacting free text at the metrics scope", async () => {
    const user = userEvent.setup();
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=avance",
      contextOverrides: { debugEnabled: true },
    });

    expect(screen.getByText("Aperçu des données envoyées à l'IA")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Calculer l'aperçu pour les 3 portées" }));

    const findSummary = (label: string) =>
      screen
        .findAllByText(label)
        .then((matches) => matches.find((node) => node.tagName === "SUMMARY")!);

    const metricsSummary = await findSummary("metrics");
    expect(metricsSummary).toBeInTheDocument();
    expect(await findSummary("metrics_and_structure")).toBeInTheDocument();
    expect((await findSummary("full")).tagName).toBe("SUMMARY");

    const metricsPre = metricsSummary.parentElement?.querySelector("pre");
    expect(metricsPre?.textContent).not.toContain('"notes"');

    const fullSummary = await findSummary("full");
    const fullPre = fullSummary.parentElement?.querySelector("pre");
    expect(fullPre?.textContent).toContain('"notes"');
  });
});

describe("SettingsPage AI max tokens", () => {
  it("shows the max-tokens field and saves a custom value", async () => {
    const user = userEvent.setup();
    const updateSettings = vi.fn().mockResolvedValue(undefined);

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=ia",
      contextOverrides: { updateSettings },
    });

    const input = screen.getByLabelText("Jetons max de réponse IA");
    expect(input).toHaveValue(4096);

    fireEvent.change(input, { target: { value: "700" } });
    await user.click(screen.getByRole("button", { name: "Enregistrer les paramètres" }));

    await waitFor(() => {
      expect(updateSettings.mock.calls[0][0](defaultAppSettings())).toMatchObject({
        aiMaxTokens: 700,
      });
    });
  });
});

describe("SettingsPage AI pastor toggle", () => {
  it("persists the aiPastorEnabled toggle", async () => {
    const user = userEvent.setup();
    const updateSettings = vi.fn().mockResolvedValue(undefined);

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=ia",
      contextOverrides: { updateSettings },
    });

    const checkbox = screen.getByRole("checkbox", {
      name: "Activer le pasteur IA (verset du jour)",
    });
    expect(checkbox).not.toBeChecked();

    // A switch needs no save button.
    await user.click(checkbox);

    await waitFor(() => {
      expect(updateSettings.mock.calls[0][0](defaultAppSettings())).toMatchObject({
        aiPastorEnabled: true,
      });
    });
  });
});

describe("SettingsPage AI cost and analytics", () => {
  const seedUsageMessage = async (repository: MemoryRepository) => {
    await repository.saveAiMessage({
      id: "settings-usage-msg",
      surface: "coach_pulse",
      scopeKey: "2026-08-29",
      stance: "open",
      kind: "open",
      inputHash: "settings-usage",
      promptVersion: "coach_pulse.v1",
      model: "test",
      status: "ok",
      bodyJson: null,
      bodyText: null,
      deltaClass: null,
      notified: false,
      tokensPrompt: 200,
      tokensCompletion: 100,
      latencyMs: null,
      createdAt: new Date().toISOString(),
    });
  };

  it("renders the monthly cost dashboard and coach analytics sections with loaded totals", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedUsageMessage(repository);

    await renderWithApp(<SettingsPage />, { route: "/parametres?section=avance", repository });

    expect(screen.getByText("Coût IA (mois en cours)")).toBeInTheDocument();
    expect(screen.getByText("Analytique coach")).toBeInTheDocument();
    expect(screen.getByText("Versions de prompt actives")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Jetons entrée").parentElement).toHaveTextContent("200");
    });
    expect(screen.getByText("Jetons sortie").parentElement).toHaveTextContent("100");
    expect(screen.getByText("Appels enregistrés").parentElement).toHaveTextContent("1");
  });

  it("does not re-fetch usage when editing the approximate rate", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await seedUsageMessage(repository);

    const computeSpy = vi.spyOn(repository, "computeAiUsageForMonth");

    await renderWithApp(<SettingsPage />, { route: "/parametres?section=avance", repository });

    await waitFor(() => {
      expect(screen.getByText("Jetons entrée").parentElement).toHaveTextContent("200");
    });

    const initialCalls = computeSpy.mock.calls.length;

    const rateInput = screen.getByLabelText("Tarif approximatif IA (USD / million de jetons)");
    await user.clear(rateInput);
    await user.type(rateInput, "2");

    await waitFor(() => {
      expect(screen.getByText("Coût estimé").parentElement).toHaveTextContent("0,0006");
    });

    expect(computeSpy.mock.calls.length).toBe(initialCalls);
  });

  it("shows an analytics error banner instead of hiding the section", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    vi.spyOn(repository, "listAiMessagesSince").mockRejectedValue(new Error("db unavailable"));

    await renderWithApp(<SettingsPage />, { route: "/parametres?section=avance", repository });

    expect(await screen.findByText("Analytique coach")).toBeInTheDocument();
    expect(
      screen.getByText("Impossible de charger l'analytique coach. Réessaie plus tard."),
    ).toBeInTheDocument();
  });
});

describe("SettingsPage sauvegarde destination", () => {
  it("shows an unconfigured destination, a missing-folder warning, and a disabled export", async () => {
    await renderWithApp(<SettingsPage />, { route: "/parametres?section=sauvegarde" });

    expect(screen.getAllByText("Mode aperçu").length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        "Choisis un dossier de sauvegarde pour activer les exports et les sauvegardes automatiques.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Exporter une sauvegarde maintenant" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Choisir le dossier Google Drive" })).toBeDisabled();
  });

  it("keeps the missing-folder warning when automatic sauvegarde is disabled", async () => {
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=sauvegarde",
      contextOverrides: {
        settings: {
          ...defaultAppSettings(),
          autoBackupEnabled: false,
        },
      },
    });

    expect(
      screen.getByText(
        "Choisis un dossier de sauvegarde pour activer les exports et les sauvegardes automatiques.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Exporter une sauvegarde maintenant" }),
    ).toBeDisabled();
  });

  it("shows preview labels for a chosen folder and keeps export disabled in browser preview", async () => {
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=sauvegarde",
      contextOverrides: {
        settings: {
          ...defaultAppSettings(),
          backupDestinationDir: "/Users/didia/Drive/TrackDidia",
        },
      },
    });

    expect(screen.getAllByText("Mode aperçu").length).toBeGreaterThan(0);
    expect(screen.queryByText("/Users/didia/Drive/TrackDidia")).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        "Choisis un dossier de sauvegarde pour activer les exports et les sauvegardes automatiques.",
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Exporter une sauvegarde maintenant" }),
    ).toBeDisabled();
  });

  it("shows the resolved environment sauvegarde folder outside preview", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    vi.spyOn(repository, "getStorageInfo").mockResolvedValue({
      databasePath: "/tmp/trackdidia.dev.db",
      connectionString: "sqlite:trackdidia.dev.db",
      environment: "development",
      backupDir: "/Users/didia/Drive/TrackDidia/backups-dev",
    });

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=sauvegarde",
      repository,
      contextOverrides: {
        browserPreview: false,
        settings: {
          ...defaultAppSettings(),
          backupDestinationDir: "/Users/didia/Drive/TrackDidia",
        },
      },
    });

    expect(
      await screen.findByText("/Users/didia/Drive/TrackDidia/backups-dev"),
    ).toBeInTheDocument();
  });

  it("saves a picked Google Drive folder from the native dialog", async () => {
    const user = userEvent.setup();
    const updateSettings = vi.fn().mockResolvedValue(undefined);
    vi.mocked(open).mockResolvedValue("/Users/didia/Drive/TrackDidia");

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=sauvegarde",
      contextOverrides: {
        browserPreview: false,
        updateSettings,
      },
    });

    await user.click(screen.getByRole("button", { name: "Choisir le dossier Google Drive" }));

    await waitFor(() => {
      expect(updateSettings.mock.calls[0][0](defaultAppSettings())).toMatchObject({
        backupDestinationDir: "/Users/didia/Drive/TrackDidia",
      });
    });
    expect(screen.getByText("Dossier de sauvegarde enregistré.")).toBeInTheDocument();
  });
});

it("saves an AI edit from a stale form without resetting newer settings fields", async () => {
  const user = userEvent.setup();
  const repository = new MemoryRepository();
  await renderWithApp(<SettingsPage />, { repository, route: "/parametres?section=ia" });
  await repository.updateSettings((current) => ({
    ...current,
    rescuetimeApiKey: "test-only-key",
    lastBackupAt: "newer-backup",
    gtdImportDoneAt: "imported",
    aiMaxTokensUpgradeDoneAt: "upgraded",
  }));
  fireEvent.change(screen.getByLabelText("Jetons max de réponse IA"), { target: { value: "800" } });
  await user.click(screen.getByRole("button", { name: "Enregistrer les paramètres" }));
  expect(await repository.getSettings()).toMatchObject({
    aiMaxTokens: 800,
    rescuetimeApiKey: "test-only-key",
    lastBackupAt: "newer-backup",
    gtdImportDoneAt: "imported",
    aiMaxTokensUpgradeDoneAt: "upgraded",
  });
});

describe("SettingsPage multi-device sync card", () => {
  it("appears without debug mode", async () => {
    await renderWithApp(<SettingsPage />, { contextOverrides: { debugEnabled: false } });
    expect(
      screen.getByText("Synchronisation multi-ordinateurs (expérimental)"),
    ).toBeInTheDocument();
  });

  it("appears with debug mode on", async () => {
    await renderWithApp(<SettingsPage />, { contextOverrides: { debugEnabled: true } });

    expect(
      screen.getByText("Synchronisation multi-ordinateurs (expérimental)"),
    ).toBeInTheDocument();
  });
});

describe("SettingsPage sauvegarde folder picker and the shared GTD folder", () => {
  const pick = async (chosen: string, syncGtdFolderDir: string) => {
    vi.mocked(open).mockReset();
    vi.mocked(open).mockResolvedValue(chosen);
    const updateSettings = vi.fn().mockResolvedValue(undefined);
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=sauvegarde",
      contextOverrides: {
        browserPreview: false,
        updateSettings,
        settings: { ...defaultAppSettings(), syncGtdFolderDir },
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Choisir le dossier Google Drive" }));
    return updateSettings;
  };

  it.each([
    ["the shared GTD folder", "/Drive/Shared/GTD"],
    ["a folder inside it", "/Drive/Shared/GTD/archive"],
    ["a folder around it", "/Drive/Shared"],
  ])("refuses %s as the sauvegarde destination and saves nothing", async (_label, chosen) => {
    const updateSettings = await pick(chosen, "/Drive/Shared/GTD");
    expect(await screen.findByText(/ne peut pas être le dossier GTD partagé/)).toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("accepts any folder when no GTD folder is set, and a folder apart from it", async () => {
    let updateSettings = await pick("/Drive/Shared/GTD", "");
    expect(await screen.findByText("Dossier de sauvegarde enregistré.")).toBeInTheDocument();
    expect(updateSettings).toHaveBeenCalledTimes(1);
    document.body.innerHTML = "";
    updateSettings = await pick("/Drive/Perso", "/Drive/Shared/GTD");
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  });
});

describe("work profile settings", () => {
  it("hides personal and finance controls while keeping sauvegarde and the LLM bridge", async () => {
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=sauvegarde",
      contextOverrides: { deviceProfile: "work", debugEnabled: true },
    });
    expect(screen.queryByLabelText("Clé API OpenRouter")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Clé API RescueTime")).not.toBeInTheDocument();
    expect(screen.queryByText("Aperçu des données envoyées à l'IA")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sauvegarde" })).toBeInTheDocument();
    expect(screen.getByText("Connexion LLM (MCP)")).toBeInTheDocument();
    expect(screen.getByText(/Profil travail : seules/)).toBeInTheDocument();
    expect(screen.queryByText(/Profil personnel : tout/)).not.toBeInTheDocument();
  });
});
