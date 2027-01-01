import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppContextValue } from "../../app/app-context";
import { defaultHealthMergePreferences, type HealthSource } from "../../domain/health";
import { getTodayDate } from "../../lib/date";
import type { HealthClientIds, HealthSyncSummary } from "../../lib/health-sync";
import { makeFakeProviders, makeRecord } from "../../lib/health-sync/test-helpers";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { HealthSourcesSection } from "./HealthSourcesSection";

const SECRET = "fake-client-secret-value";

const connectSource = async (
  repository: MemoryRepository,
  source: HealthSource,
  overrides: Record<string, unknown> = {},
) => {
  await repository.saveHealthConnection({
    ...(await repository.getHealthConnection(source)),
    enabled: true,
    connected: true,
    accountLabel: `compte ${source}`,
    connectedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  });
};

interface Options {
  repository?: MemoryRepository;
  clientIds?: HealthClientIds;
  context?: Partial<AppContextValue>;
}

const renderSection = async (options: Options = {}) => {
  const repository = options.repository ?? new MemoryRepository();
  const fakes = makeFakeProviders();
  const notifyHealthDataChanged = vi.fn();
  const readClientIds = vi.fn(
    async () =>
      options.clientIds ?? { oura: "", google_health: "", renpho: "", renphoReadAccount: null },
  );
  const rendered = await renderWithApp(
    <HealthSourcesSection providers={fakes.providers} readClientIds={readClientIds} />,
    {
      repository,
      contextOverrides: { browserPreview: false, notifyHealthDataChanged, ...options.context },
    },
  );
  return { ...rendered, ...fakes, notifyHealthDataChanged, readClientIds };
};

const card = (name: string) => within(screen.getByRole("region", { name }));

const input = (scope: ReturnType<typeof within>, label: string) =>
  scope.getByLabelText(label) as HTMLInputElement;

const button = (scope: ReturnType<typeof within>, name: RegExp) =>
  scope.getByRole("button", { name }) as HTMLButtonElement;

const fillAndConnect = (name: string) => {
  const scope = card(name);
  fireEvent.change(input(scope, "Identifiant client"), { target: { value: "fake-id" } });
  fireEvent.change(input(scope, "Secret client"), { target: { value: SECRET } });
  fireEvent.click(button(scope, /^Connecter/));
};

describe("HealthSourcesSection gating", () => {
  it.each([
    [{ browserPreview: true }, "Disponible uniquement dans l'application de bureau."],
    [{ deviceProfile: "work" as const }, /réservées au profil personnel/],
    [{ healthSyncAvailable: false }, /indisponible dans cette session/],
  ])("explains why it is disabled (%o)", async (context, message) => {
    const { readClientIds } = await renderSection({ context });

    expect(screen.getByRole("region", { name: "Données de santé" })).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(readClientIds).not.toHaveBeenCalled();
  });

  it("offers a retry when loading fails", async () => {
    const repository = new MemoryRepository();
    const list = vi
      .spyOn(repository, "listHealthConnections")
      .mockRejectedValueOnce(new Error("boom"));
    await renderSection({ repository });

    fireEvent.click(await screen.findByRole("button", { name: "Réessayer" }));

    expect(await screen.findByRole("region", { name: "Oura Ring" })).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe("HealthSourcesSection cards", () => {
  it("shows the redirect URI, the unverified-app note and unconfigured cards", async () => {
    await renderSection();

    expect(
      (
        screen.getByLabelText(
          "URI de redirection à enregistrer chez Oura et Google",
        ) as HTMLInputElement
      ).value,
    ).toBe("http://localhost:47822/oauth/callback");
    expect(card("Google Health").getByText(/application non vérifiée/)).toBeInTheDocument();
    expect(card("Oura Ring").getByText("Non configuré")).toBeInTheDocument();
    expect(card("Oura Ring").queryByRole("checkbox")).not.toBeInTheDocument();
    expect(input(card("Oura Ring"), "Secret client").type).toBe("password");
  });

  it("pre-fills a saved client id, never a secret, and reconnects with the vault entry", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await connectSource(repository, "oura", {
      needsReconnect: true,
      lastSyncStatus: "error",
      lastSyncAt: "2026-12-08T09:00:00.000Z",
      lastError: "Reconnexion nécessaire : accès révoqué.",
    });
    const { oura } = await renderSection({
      repository,
      clientIds: { oura: "saved-id", google_health: "", renpho: "", renphoReadAccount: null },
    });
    const scope = card("Oura Ring");

    expect(input(scope, "Identifiant client").value).toBe("saved-id");
    expect(input(scope, "Secret client").value).toBe("");
    expect(scope.getByText("Reconnexion nécessaire")).toBeInTheDocument();
    expect(scope.getByText(/l'accès accordé a expiré ou a été révoqué/)).toBeInTheDocument();
    expect(scope.getByText(/Dernière erreur : Reconnexion/)).toBeInTheDocument();
    expect(scope.getByText("Échec de la synchronisation")).toBeInTheDocument();
    expect(scope.getByText("compte oura")).toBeInTheDocument();
    expect(button(scope, /^Synchroniser maintenant/).disabled).toBe(true);

    fireEvent.click(button(scope, /^Reconnecter/));

    expect(await scope.findByText("Connecté : oura account.")).toBeInTheDocument();
    expect(oura.saved).toEqual([]);
  });

  it("connects, shows the warnings and clears the secret", async () => {
    const { google, repository, notifyHealthDataChanged, container } = await renderSection();
    google.connectImpl = async () => ({
      accountLabel: "Google Health (…1234)",
      connectedAt: "2026-12-09T10:00:00.000Z",
      warnings: [{ code: "partial_scopes", message: "Autorisations incomplètes." }],
    });

    fillAndConnect("Google Health");

    const scope = card("Google Health");
    expect(await scope.findByRole("status")).toHaveTextContent("Connecté : Google Health (…1234).");
    expect(scope.getByRole("status")).toHaveTextContent("Autorisations incomplètes.");
    expect(google.saved).toEqual([{ clientId: "fake-id", clientSecret: SECRET }]);
    expect(google.fetches).toHaveLength(1);
    expect(notifyHealthDataChanged).toHaveBeenCalled();
    expect((await repository.getHealthConnection("google_health")).connected).toBe(true);
    expect(input(scope, "Secret client").value).toBe("");
    expect(container.innerHTML).not.toContain(SECRET);
    expect(
      [...container.querySelectorAll("input")].some((element) => element.value === SECRET),
    ).toBe(false);
  });

  it("shows the account-not-linked failure and keeps the secret off screen", async () => {
    const { google, notifyHealthDataChanged, container } = await renderSection();
    google.connectImpl = async () => {
      throw new Error("account_not_linked");
    };
    google.describeError = () =>
      "Ouvrez l'application mobile Google Health, puis revenez connecter Google Health.";

    fillAndConnect("Google Health");

    expect(await card("Google Health").findByRole("alert")).toHaveTextContent(
      "Ouvrez l'application mobile Google Health",
    );
    expect(notifyHealthDataChanged).not.toHaveBeenCalled();
    expect(input(card("Google Health"), "Secret client").value).toBe("");
    expect(container.innerHTML).not.toContain(SECRET);
  });

  it("locks the other source's connect button during a consent flow", async () => {
    const { oura } = await renderSection();
    let finish: () => void = () => undefined;
    oura.connectImpl = () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ accountLabel: "a", connectedAt: "2026-12-09T10:00:00.000Z", warnings: [] });
      });

    fillAndConnect("Oura Ring");

    await waitFor(() => expect(button(card("Oura Ring"), /^Connexion…/).disabled).toBe(true));
    expect(button(card("Google Health"), /^Connecter/).disabled).toBe(true);
    finish();
    await waitFor(() => expect(button(card("Google Health"), /^Connecter/).disabled).toBe(false));
  });

  it("persists the enable toggle", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await connectSource(repository, "oura");
    await renderSection({ repository });
    const scope = card("Oura Ring");

    fireEvent.click(scope.getByRole("checkbox", { name: /^Activer la synchronisation/ }));

    expect(
      await scope.findByText("La synchronisation de cette source est désactivée."),
    ).toBeInTheDocument();
    expect((await repository.getHealthConnection("oura")).enabled).toBe(false);
    expect(button(scope, /^Synchroniser maintenant/).disabled).toBe(true);
  });

  it("syncs one source on demand and reports the outcome", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await connectSource(repository, "oura");
    const summary: HealthSyncSummary = {
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:00:01.000Z",
      forced: true,
      changed: true,
      results: [
        {
          source: "oura",
          status: "synced",
          from: "2026-12-03",
          to: "2026-12-09",
          recordCount: 4,
          changed: true,
          warnings: ["Un groupe de données a été refusé."],
          error: null,
        },
      ],
    };
    const triggerHealthSync = vi.fn(async () => summary);
    await renderSection({ repository, context: { triggerHealthSync } });

    fireEvent.click(button(card("Oura Ring"), /^Synchroniser maintenant/));

    const status = await card("Oura Ring").findByRole("status");
    expect(status).toHaveTextContent("Synchronisation terminée : 4 jours reçus.");
    expect(status).toHaveTextContent("Un groupe de données a été refusé.");
    expect(triggerHealthSync).toHaveBeenCalledWith({ force: true, sources: ["oura"] });
  });

  it("disconnects only after confirmation and deletes that source's records", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await connectSource(repository, "oura");
    await connectSource(repository, "google_health");
    const today = getTodayDate();
    await repository.upsertHealthDailyRecords([
      makeRecord("oura", today),
      makeRecord("google_health", today),
    ]);
    const { oura, notifyHealthDataChanged } = await renderSection({ repository });
    const scope = card("Oura Ring");

    fireEvent.click(button(scope, /^Déconnecter/));
    expect(scope.getByText(/Les données Oura Ring .* seront supprimées/)).toBeInTheDocument();
    fireEvent.click(scope.getByRole("button", { name: "Annuler" }));
    expect(oura.disconnects).toEqual([]);

    fireEvent.click(button(scope, /^Déconnecter/));
    fireEvent.click(scope.getByLabelText("Oublier aussi l'identifiant et le secret client"));
    fireEvent.click(scope.getByRole("button", { name: "Supprimer les données et déconnecter" }));

    expect(await scope.findByText(/les données locales ont été supprimées/)).toBeInTheDocument();
    expect(oura.disconnects).toEqual([{ forgetClient: true }]);
    expect(notifyHealthDataChanged).toHaveBeenCalled();
    const records = await repository.listHealthDailyRecords({ from: today, to: today });
    expect(records.map((record) => record.source)).toEqual(["google_health"]);
    expect((await repository.getHealthConnection("oura")).connected).toBe(false);
  });

  it("keeps everything and shows the message when disconnect fails", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await connectSource(repository, "oura");
    const { oura } = await renderSection({ repository });
    oura.disconnectImpl = async () => {
      throw new Error("vault");
    };
    const scope = card("Oura Ring");

    fireEvent.click(button(scope, /^Déconnecter/));
    fireEvent.click(scope.getByRole("button", { name: "Supprimer les données et déconnecter" }));

    expect(await scope.findByRole("alert")).toHaveTextContent("erreur oura: vault");
    expect((await repository.getHealthConnection("oura")).connected).toBe(true);
  });
});

describe("HealthSourcesSection precedence", () => {
  it("round-trips a group choice and restores the defaults", async () => {
    const { repository, notifyHealthDataChanged } = await renderSection();
    const select = () => screen.getByLabelText("Pas") as HTMLSelectElement;
    expect(select().value).toBe("google_health");

    fireEvent.change(select(), { target: { value: "oura" } });

    expect(await screen.findByText("Préférences enregistrées.")).toBeInTheDocument();
    expect(select().value).toBe("oura");
    expect((await repository.getHealthMergePreferences()).steps).toEqual(["oura", "google_health"]);
    expect(notifyHealthDataChanged).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Restaurer les valeurs par défaut" }));

    await waitFor(() => expect(select().value).toBe("google_health"));
    expect(await repository.getHealthMergePreferences()).toEqual(defaultHealthMergePreferences());
  });

  it("reports a failed save and keeps the stored value", async () => {
    const { repository } = await renderSection();
    vi.spyOn(repository, "saveHealthMergePreferences").mockRejectedValueOnce(new Error("disk"));

    fireEvent.change(screen.getByLabelText("Calories"), { target: { value: "oura" } });

    expect(
      await screen.findByText("Impossible d'enregistrer les préférences."),
    ).toBeInTheDocument();
    expect((screen.getByLabelText("Calories") as HTMLSelectElement).value).toBe("google_health");
  });
});

describe("HealthSourcesSection preview", () => {
  it("shows an empty state without data", async () => {
    await renderSection();

    expect(screen.getByText(/Aucune donnée de santé pour le moment/)).toBeInTheDocument();
  });

  it("shows merged values with their source and marks disagreements in text", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const today = getTodayDate();
    await repository.upsertHealthDailyRecords([
      makeRecord("google_health", today, { sleepMinutes: 480, steps: 9000, totalCalories: 2300 }),
      makeRecord("oura", today, { sleepMinutes: 400, steps: 9100 }),
    ]);
    await renderSection({ repository });

    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(rows).toHaveLength(8);
    const [sleep, steps, calories] = within(rows[1] as HTMLElement).getAllByRole("cell");
    expect(sleep).toHaveTextContent("8 h 00 Google Health");
    expect(sleep).toHaveTextContent("Écart entre sources");
    expect(sleep).toHaveTextContent("aussi : Oura Ring 6 h 40");
    expect(steps).toHaveTextContent("Google Health");
    expect(steps).not.toHaveTextContent("Écart entre sources");
    expect(calories).toHaveTextContent("kcal Google Health");
  });
});

describe("HealthSourcesSection forget saved client", () => {
  const forgetName = /^Oublier l'identifiant et le secret enregistrés/;

  it("lets a saved client be removed while the source is not connected, after confirmation", async () => {
    const { oura } = await renderSection({
      clientIds: { oura: "saved-id", google_health: "", renpho: "", renphoReadAccount: null },
    });
    await screen.findByRole("region", { name: "Oura Ring" });
    const scope = card("Oura Ring");
    expect(card("Google Health").queryByRole("button", { name: forgetName })).toBeNull();

    fireEvent.click(button(scope, forgetName));
    expect(oura.disconnects).toEqual([]);
    fireEvent.click(button(scope, /^Oublier$/));

    await waitFor(() => expect(oura.disconnects).toEqual([{ forgetClient: true }]));
    expect(await scope.findByText("Identifiant et secret client oubliés.")).toBeInTheDocument();
  });

  it("is not offered for a connected source", async () => {
    const repository = new MemoryRepository();
    await connectSource(repository, "oura");
    await renderSection({
      repository,
      clientIds: { oura: "saved-id", google_health: "", renpho: "", renphoReadAccount: null },
    });
    await screen.findByRole("region", { name: "Oura Ring" });
    expect(card("Oura Ring").queryByRole("button", { name: forgetName })).toBeNull();
  });
});

describe("HealthSourcesSection latest values", () => {
  it("shows each value with its age and reconnects every expired source at once", async () => {
    const repository = new MemoryRepository();
    await connectSource(repository, "oura", { needsReconnect: true });
    await connectSource(repository, "google_health");
    await repository.upsertHealthDailyRecords([
      makeRecord("oura", getTodayDate(), { steps: 4200 }),
    ]);

    const { oura, google } = await renderSection({ repository });
    const connectOura = vi.fn(oura.connectImpl);
    const connectGoogle = vi.fn(google.connectImpl);
    oura.connectImpl = connectOura;
    google.connectImpl = connectGoogle;

    const latest = within(await screen.findByRole("region", { name: "Dernières valeurs" }));
    expect(latest.getByText("4 200")).toBeInTheDocument();
    expect(latest.getAllByText(/aujourd'hui · Oura/)).not.toHaveLength(0);
    expect(latest.getByRole("status")).toHaveTextContent(/La connexion a expiré : Oura/);
    fireEvent.click(latest.getByRole("button", { name: "Reconnecter" }));
    await waitFor(() => expect(connectOura).toHaveBeenCalledTimes(1));
    expect(connectGoogle).not.toHaveBeenCalled();
  });

  it("leaves a source that was turned off alone", async () => {
    const repository = new MemoryRepository();
    await connectSource(repository, "oura", { enabled: false, needsReconnect: true });

    await renderSection({ repository });

    const latest = within(await screen.findByRole("region", { name: "Dernières valeurs" }));
    expect(latest.queryByRole("button", { name: "Reconnecter" })).toBeNull();
  });
});

describe("HealthSourcesSection RENPHO card", () => {
  const PASSWORD = " fake password ";
  const renpho = () => card("RENPHO");
  const saved = (readAccount: string | null): HealthClientIds => ({
    oura: "",
    google_health: "",
    renpho: "scale@example.com",
    renphoReadAccount: readAccount,
  });

  it("starts on a secondary account and says what each choice does to the phone", async () => {
    await renderSection();
    expect(renpho().getByText(/l'app de ton téléphone reste connectée/)).toBeInTheDocument();
    expect(input(renpho(), "E-mail du compte secondaire")).toBeInTheDocument();
    expect(input(renpho(), "Mot de passe").type).toBe("password");

    fireEvent.click(renpho().getByRole("button", { name: "Mon compte principal" }));

    expect(
      renpho().getByText(/Te connecter ici déconnecte l'app RENPHO de ton téléphone/),
    ).toBeInTheDocument();
    expect(renpho().queryByLabelText("E-mail ou nom du compte principal à lire")).toBeNull();
  });

  it("connects a secondary account, then keeps the password nowhere on screen", async () => {
    const { renpho: provider, repository, container } = await renderSection();
    fireEvent.change(input(renpho(), "E-mail du compte secondaire"), {
      target: { value: "scale@example.com" },
    });
    fireEvent.change(input(renpho(), "Mot de passe"), { target: { value: PASSWORD } });
    fireEvent.click(button(renpho(), /^Connecter/));
    expect(await renpho().findByText(/Entre l'e-mail ou le nom du compte principal/)).toBeVisible();
    expect(provider.saved).toEqual([]);

    fireEvent.change(input(renpho(), "E-mail ou nom du compte principal à lire"), {
      target: { value: "main@example.com" },
    });
    fireEvent.click(button(renpho(), /^Connecter/));

    expect(await renpho().findByText("Connecté : renpho account.")).toBeInTheDocument();
    expect(provider.saved).toEqual([
      { clientId: "scale@example.com", clientSecret: PASSWORD, readAccount: "main@example.com" },
    ]);
    expect((await repository.getHealthConnection("renpho")).connected).toBe(true);
    expect(container.innerHTML).not.toContain(PASSWORD.trim());
    expect([...container.querySelectorAll("input")].some((el) => el.value === PASSWORD)).toBe(
      false,
    );
  });

  it("connects the main account when that is what was chosen", async () => {
    const { renpho: provider } = await renderSection();
    fireEvent.click(renpho().getByRole("button", { name: "Mon compte principal" }));
    fireEvent.change(input(renpho(), "E-mail du compte RENPHO"), {
      target: { value: "main@example.com" },
    });
    fireEvent.change(input(renpho(), "Mot de passe"), { target: { value: PASSWORD } });
    fireEvent.click(button(renpho(), /^Connecter/));
    await renpho().findByText("Connecté : renpho account.");
    expect(provider.saved).toEqual([
      { clientId: "main@example.com", clientSecret: PASSWORD, readAccount: null },
    ]);
  });

  it("reloads health views after a failed connect, which may have dropped days", async () => {
    const { renpho: provider, notifyHealthDataChanged } = await renderSection();
    provider.connectImpl = async () => {
      throw new Error("vault_unavailable");
    };
    fireEvent.click(renpho().getByRole("button", { name: "Mon compte principal" }));
    fireEvent.change(input(renpho(), "E-mail du compte RENPHO"), {
      target: { value: "main@example.com" },
    });
    fireEvent.change(input(renpho(), "Mot de passe"), { target: { value: PASSWORD } });
    fireEvent.click(button(renpho(), /^Connecter/));
    await renpho().findByText(/vault_unavailable/);
    expect(notifyHealthDataChanged).toHaveBeenCalled();
  });

  it("explains an ended session and reconnects with the saved password in one click", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await connectSource(repository, "renpho", { needsReconnect: true });
    await repository.upsertHealthDailyRecords([
      { ...makeRecord("renpho", getTodayDate()), weightKg: 80.4 },
    ]);
    const { renpho: provider } = await renderSection({ repository, clientIds: saved(null) });

    expect(renpho().getByText(/RENPHO a mis fin à la session/)).toBeInTheDocument();
    // A new login signs the phone out: never offered without that explanation.
    expect(screen.getAllByRole("button", { name: /^Reconnecter/ })).toHaveLength(1);

    fireEvent.click(button(renpho(), /^Reconnecter/));
    await renpho().findByText("Connecté : renpho account.");
    expect(provider.saved).toEqual([]);
  });

  it("shows the last weight with its decimal", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await connectSource(repository, "renpho");
    await repository.upsertHealthDailyRecords([
      { ...makeRecord("renpho", getTodayDate()), weightKg: 80.44 },
    ]);
    await renderSection({ repository, clientIds: saved("main@example.com") });
    const row = (await screen.findByText("Poids (kg)")).closest("li, tr, div") as HTMLElement;
    expect(row).toHaveTextContent("80,4");
  });
});
