import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { syncController } from "../test/sync-fixtures";
import { SettingsPage } from "./SettingsPage";

const connectCalendarSyncAccountMock = vi.fn();
const reconnectCalendarSyncAccountMock = vi.fn();
const disconnectCalendarSyncAccountMock = vi.fn();
const syncNowMock = vi.fn();
const confirmMassDeleteMock = vi.fn();

vi.mock("../lib/calendar/connect", () => ({
  connectCalendarSyncAccount: (...args: unknown[]) => connectCalendarSyncAccountMock(...args),
  reconnectCalendarSyncAccount: (...args: unknown[]) => reconnectCalendarSyncAccountMock(...args),
  disconnectCalendarSyncAccount: (...args: unknown[]) => disconnectCalendarSyncAccountMock(...args),
}));

vi.mock("../lib/calendar/reconciler", async () => {
  const actual = await vi.importActual<typeof import("../lib/calendar/reconciler")>(
    "../lib/calendar/reconciler",
  );
  return {
    ...actual,
    syncNow: (...args: unknown[]) => syncNowMock(...args),
    confirmMassDelete: (...args: unknown[]) => confirmMassDeleteMock(...args),
  };
});

beforeEach(() => {
  connectCalendarSyncAccountMock.mockReset().mockResolvedValue({ ok: true });
  reconnectCalendarSyncAccountMock.mockReset().mockResolvedValue({ ok: true });
  disconnectCalendarSyncAccountMock.mockReset().mockResolvedValue(undefined);
  syncNowMock.mockReset().mockResolvedValue({ ok: true });
  confirmMassDeleteMock.mockReset().mockResolvedValue({ ok: true });
});

describe("SettingsPage calendar sync card", () => {
  it("is disabled in browser preview", async () => {
    await renderWithApp(<SettingsPage />, { route: "/parametres?section=connexions" });

    expect(screen.getByText("Calendrier Google")).toBeInTheDocument();
    expect(
      screen.getByText(/Synchronisation du calendrier indisponible en prévisualisation navigateur/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connecter" })).not.toBeInTheDocument();
  });

  it("persists the enable toggle", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });

    const checkbox = await screen.findByRole("checkbox", {
      name: "Activer la synchronisation du calendrier",
    });
    expect(checkbox).not.toBeChecked();

    await user.click(checkbox);
    const calendarSection = screen.getByRole("region", { name: "Calendrier Google" });
    await user.click(within(calendarSection).getByRole("button", { name: "Enregistrer" }));

    await waitFor(async () => {
      const saved = await repository.getCalendarSyncSettings();
      expect(saved.enabled).toBe(true);
    });
  });

  it("blocks enabling when a peer runs the calendar and allows it after resolution", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    const checkCalendarPeers = vi
      .fn()
      .mockResolvedValueOnce("Le calendrier est actif sur Maison.")
      .mockResolvedValueOnce(null);
    const publishCalendarState = vi.fn().mockResolvedValue(true);
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: {
        browserPreview: false,
        sync: syncController({ checkCalendarPeers, publishCalendarState }),
      },
    });
    await user.click(
      await screen.findByRole("checkbox", { name: "Activer la synchronisation du calendrier" }),
    );
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    await user.click(within(section).getByRole("button", { name: "Enregistrer" }));
    expect(within(section).getByRole("alert")).toHaveTextContent("Maison");
    expect((await repository.getCalendarSyncSettings()).enabled).toBe(false);
    expect(publishCalendarState).not.toHaveBeenCalled();
    await user.click(within(section).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(publishCalendarState).toHaveBeenCalledTimes(1));
    expect((await repository.getCalendarSyncSettings()).enabled).toBe(true);
  });

  it("visibly reports when the saved calendar state could not be published", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: {
        browserPreview: false,
        sync: syncController({
          checkCalendarPeers: vi.fn().mockResolvedValue(null),
          publishCalendarState: vi.fn().mockResolvedValue(false),
        }),
      },
    });
    await user.click(
      await screen.findByRole("checkbox", { name: "Activer la synchronisation du calendrier" }),
    );
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    await user.click(within(section).getByRole("button", { name: "Enregistrer" }));
    expect(await within(section).findByText(/état n’a pas pu être publié/)).toBeInTheDocument();
    expect((await repository.getCalendarSyncSettings()).enabled).toBe(true);
  });

  it("disables connect without an OAuth client id, enables it once one is entered", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
    });

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });

    const connectButton = await screen.findByRole("button", { name: "Connecter" });
    expect(connectButton).toBeDisabled();

    const clientIdInput = screen.getByLabelText("Identifiant client OAuth (avancé)");
    await user.type(clientIdInput, "client-id.apps.googleusercontent.com");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Connecter" })).toBeEnabled();
    });
  });

  it("shows reconnect and disconnect once an account is connected", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client-id",
      connectedAccountId: "person@example.com",
      calendarId: "calendar-1",
      state: "active",
    });

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });

    expect(await screen.findByRole("button", { name: "Reconnecter" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Déconnecter" })).toBeInTheDocument();
    expect(screen.getByText("person@example.com")).toBeInTheDocument();
  });
  it("waits for the initial row before showing editable controls or disconnected status", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    const row = {
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      connectedAccountId: "person@example.com",
      calendarId: "calendar",
      state: "active" as const,
    };
    let finishLoad!: (value: typeof row) => void;
    vi.spyOn(repository, "getCalendarSyncSettings").mockImplementation(
      () =>
        new Promise((resolve) => {
          finishLoad = resolve;
        }),
    );
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    expect(within(section).getByText("Chargement du calendrier…")).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Enregistrer" })).not.toBeInTheDocument();
    expect(within(section).queryByText("Déconnecté")).not.toBeInTheDocument();
    await act(async () => finishLoad(row));
    expect(await within(section).findByText("person@example.com")).toBeInTheDocument();
  });

  it("saves preferences against the latest identity without deleting existing links", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    const checkbox = await screen.findByRole("checkbox", {
      name: "Activer la synchronisation du calendrier",
    });
    const connected = await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      connectedAccountId: "person@example.com",
      calendarId: "calendar",
      state: "active",
      generation: 7,
    });
    const link = {
      taskId: "task",
      occurrenceKey: "2026-10-04",
      eventId: "event",
      calendarId: "calendar",
      generation: 7,
      state: "synced" as const,
      detachReason: null,
      payloadSignature: "payload",
      eventStartAt: "2026-10-04T10:00:00.000Z",
      failureCount: 0,
      lastError: null,
      createdAt: connected.createdAt,
      updatedAt: connected.updatedAt,
    };
    await repository.saveCalendarSyncLink(link);
    await user.click(checkbox);
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    await user.click(within(section).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() =>
      expect(within(section).getByText("Paramètres enregistrés.")).toBeInTheDocument(),
    );
    expect(await repository.getCalendarSyncSettings()).toMatchObject({
      connectedAccountId: "person@example.com",
      calendarId: "calendar",
      state: "active",
      generation: 7,
    });
    expect(await repository.listCalendarSyncLinks()).toEqual([link]);
  });

  it("blocks account connection when another laptop reconciles", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client",
    });
    const checkCalendarPeers = vi.fn().mockResolvedValue("Le calendrier est actif sur Maison.");
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false, sync: syncController({ checkCalendarPeers }) },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Connecter" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Maison");
    expect(connectCalendarSyncAccountMock).not.toHaveBeenCalled();
  });

  it("guards rapid Connect clicks and disables every preference control until completion", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client",
    });
    let finishConnect!: (value: { ok: boolean }) => void;
    connectCalendarSyncAccountMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishConnect = resolve;
        }),
    );
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    const connect = await within(section).findByRole("button", { name: "Connecter" });
    act(() => {
      fireEvent.click(connect);
      fireEvent.click(connect);
    });
    await waitFor(() => expect(connectCalendarSyncAccountMock).toHaveBeenCalledOnce());
    expect(within(section).getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    expect(within(section).getByRole("checkbox")).toBeDisabled();
    expect(within(section).getByLabelText("Identifiant client OAuth (avancé)")).toBeDisabled();
    expect(within(section).getByRole("button", { name: "Connexion..." })).toBeDisabled();
    await act(async () => finishConnect({ ok: true }));
    expect(await within(section).findByRole("button", { name: "Connecter" })).toBeEnabled();
    expect(within(section).queryByText(/Une autre connexion OAuth/)).not.toBeInTheDocument();
  });

  it("passes the typed client secret to Connect and clears the field", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client",
    });
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    const secret = await within(section).findByLabelText("Secret client OAuth");
    await user.type(secret, "shh");
    await user.click(within(section).getByRole("button", { name: "Connecter" }));

    await waitFor(() =>
      expect(connectCalendarSyncAccountMock).toHaveBeenCalledWith(repository, {
        clientId: "client",
        clientSecret: "shh",
      }),
    );
    expect(secret).toHaveValue("");
    expect(JSON.stringify(await repository.getCalendarSyncSettings())).not.toContain("shh");
  });

  it.each(["access_denied", "unrecognized_code"])("shows French copy for %s", async (error) => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client",
    });
    connectCalendarSyncAccountMock.mockResolvedValue({ ok: false, error });
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    const connect = await screen.findByRole("button", { name: "Connecter" });
    await user.click(connect);
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    expect(
      await within(section).findByText(
        error === "access_denied"
          ? "Connexion annulée. Tu peux réessayer."
          : "La connexion au calendrier Google a échoué.",
      ),
    ).toBeInTheDocument();
    expect(within(section).queryByText(error)).not.toBeInTheDocument();
  });

  it("calls syncNow from the manual sync button once connected", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client-id",
      connectedAccountId: "person@example.com",
      calendarId: "calendar-1",
      state: "active",
    });

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });

    const syncButton = await screen.findByRole("button", { name: "Synchroniser maintenant" });
    await user.click(syncButton);

    await waitFor(() => {
      expect(syncNowMock).toHaveBeenCalledWith(repository);
    });
  });

  it("disables manual sync for a connected account with syncing switched off", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: false,
      connectedAccountId: "person@example.com",
      calendarId: "calendar-1",
      state: "active",
    });
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    const button = await screen.findByRole("button", { name: "Synchroniser maintenant" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(syncNowMock).not.toHaveBeenCalled();
  });

  it.each([
    ["disabled", "La synchronisation est désactivée. Active-la puis enregistre les paramètres."],
    ["missing_client_id", "Identifiant client OAuth manquant."],
    [
      "gated",
      "La synchronisation est suspendue. Vérifie la connexion et les confirmations en attente.",
    ],
    [
      "calendar_sync_rate_limited",
      "Google limite les appels au calendrier. La synchronisation automatique reprendra dans 15 minutes.",
    ],
    ["unexpected_failure", "La synchronisation du calendrier a échoué."],
  ])("shows French feedback when manual sync returns %s", async (reason, message) => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      connectedAccountId: "person@example.com",
      calendarId: "calendar-1",
      state: "active",
    });
    syncNowMock.mockResolvedValue({ ok: false, reason });
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Synchroniser maintenant" }));
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    expect(await within(section).findByText(message)).toBeInTheDocument();
    expect(within(section).queryByText(reason)).not.toBeInTheDocument();
  });

  it("shows translated stored failures without exposing raw codes", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      lastError: "calendar_sync_rate_limited",
    });
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    const section = screen.getByRole("region", { name: "Calendrier Google" });
    expect(
      await within(section).findByText(/Dernière erreur: Google limite les appels au calendrier/),
    ).toBeInTheDocument();
    expect(within(section).queryByText(/calendar_sync_rate_limited/)).not.toBeInTheDocument();
  });

  it("shows French feedback when mass-delete confirmation cannot run", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      connectedAccountId: "person@example.com",
      calendarId: "calendar-1",
      state: "needs_confirmation",
      lastError: "calendar_sync_mass_delete:12",
    });
    confirmMassDeleteMock.mockResolvedValue({ ok: false, reason: "gated" });
    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Confirmer la suppression" }));
    expect(
      await screen.findByText(
        "La synchronisation est suspendue. Vérifie la connexion et les confirmations en attente.",
      ),
    ).toBeInTheDocument();
  });

  it("shows the needs_confirmation banner and reruns via confirmMassDelete", async () => {
    const user = userEvent.setup();
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client-id",
      connectedAccountId: "person@example.com",
      calendarId: "calendar-1",
      state: "needs_confirmation",
      lastError: "calendar_sync_mass_delete:12",
    });

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });

    expect(await screen.findByText(/veut supprimer 12 entrées du calendrier/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirmer la suppression" }));

    await waitFor(() => {
      expect(confirmMassDeleteMock).toHaveBeenCalledWith(repository, 12);
    });
  });

  it("shows the reconnect_required prompt", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveCalendarSyncSettings({
      ...(await repository.getCalendarSyncSettings()),
      enabled: true,
      oauthClientId: "client-id",
      connectedAccountId: "person@example.com",
      calendarId: "calendar-1",
      state: "reconnect_required",
    });

    await renderWithApp(<SettingsPage />, {
      route: "/parametres?section=connexions",
      repository,
      contextOverrides: { browserPreview: false },
    });

    expect(await screen.findByText(/La connexion a expiré ou a été révoquée/)).toBeInTheDocument();
  });
});
