import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../../domain/settings";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { LlmBridgeSection } from "./LlmBridgeSection";

describe("LlmBridgeSection", () => {
  it("is read-only in browser preview", async () => {
    await renderWithApp(<LlmBridgeSection />, { contextOverrides: { browserPreview: true } });

    expect(screen.getByText("Disponible uniquement dans l'application de bureau.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Enregistrer la connexion LLM" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("enables and persists the port, without creating a token on its own", async () => {
    const { repository } = await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: { browserPreview: false },
    });

    fireEvent.click(screen.getByLabelText("Activer la connexion LLM"));
    fireEvent.change(screen.getByLabelText("Port local"), { target: { value: "50123" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer la connexion LLM" }));

    await waitFor(async () => {
      const saved = await repository.getSettings();
      expect(saved.llmBridgeEnabled).toBe(true);
      expect(saved.llmBridgePort).toBe(50_123);
      expect(saved.llmBridgeToken).toBe("");
    });
    expect(await repository.listAssistantClients()).toEqual([]);
  });

  it("rejects an out-of-range port without saving", async () => {
    const { repository } = await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: { browserPreview: false },
    });

    fireEvent.click(screen.getByLabelText("Activer la connexion LLM"));
    fireEvent.change(screen.getByLabelText("Port local"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer la connexion LLM" }));

    expect(
      await screen.findByText("Le port doit être un entier entre 1024 et 65535."),
    ).toBeTruthy();
    expect((await repository.getSettings()).llmBridgeEnabled).toBe(false);
  });

  it("saves the contexts hidden from clients and shows them again", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    await repository.saveContext({
      id: "context:personal",
      name: "Personal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const options = {
      repository,
      contextOverrides: { browserPreview: false, deviceProfile: "work" as const },
    };
    const first = await renderWithApp(<LlmBridgeSection />, options);

    expect(await screen.findByText(/tu peux masquer le contexte Personal/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Personal"));
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer la connexion LLM" }));
    await waitFor(async () => {
      expect((await repository.getSettings()).llmBridgeExcludedContextIds).toEqual([
        "context:personal",
      ]);
    });
    first.unmount();

    const settings = await repository.getSettings();
    await renderWithApp(<LlmBridgeSection />, {
      repository,
      contextOverrides: { browserPreview: false, settings },
    });
    expect(((await screen.findByLabelText("Personal")) as HTMLInputElement).checked).toBe(true);
  });

  it("shows the endpoint and status once enabled", async () => {
    await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: {
        browserPreview: false,
        settings: { ...defaultAppSettings(), llmBridgeEnabled: true },
        llmBridgeStatus: { state: "running", port: 47_821 },
      },
    });

    expect(screen.getByText("Active sur 127.0.0.1:47821")).toBeTruthy();
    expect((screen.getByLabelText("Adresse") as HTMLInputElement).value).toBe(
      "http://127.0.0.1:47821/mcp",
    );
  });

  it("creates a client and shows its token once", async () => {
    const { repository } = await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: { browserPreview: false },
    });

    fireEvent.change(screen.getByLabelText("Nom du client"), { target: { value: "Mails" } });
    fireEvent.change(screen.getByLabelText("Type de client"), { target: { value: "capture" } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le client" }));

    const token = (await screen.findByLabelText("Jeton")) as HTMLInputElement;
    expect(token.value).toMatch(/^[0-9a-f]{64}$/);
    const [client] = await repository.listAssistantClients();
    expect(client).toMatchObject({ name: "Mails", preset: "capture" });
    expect(client.tokenHash).not.toBe(token.value);

    fireEvent.click(screen.getByRole("button", { name: "C'est copié" }));
    expect(screen.queryByLabelText("Jeton")).toBeNull();
    // An email client has no section to tick.
    expect(screen.queryByText("Ce que ce client peut lire")).toBeNull();
  });

  it("ticks a section, warns about a private one, and revokes after a confirmation", async () => {
    const { repository } = await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: { browserPreview: false },
    });
    fireEvent.change(screen.getByLabelText("Nom du client"), { target: { value: "Claude" } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le client" }));
    await screen.findByText("Ce que ce client peut lire");

    fireEvent.click(screen.getByLabelText("Principes"));

    expect(await screen.findByText(/peut sortir avec eux/)).toBeTruthy();
    expect((await repository.listAssistantClients())[0].readSections).toContain("principles");

    fireEvent.click(screen.getByRole("button", { name: "Révoquer" }));
    expect((await repository.listAssistantClients())[0].revokedAt).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la révocation" }));

    await waitFor(async () => {
      expect((await repository.listAssistantClients())[0].revokedAt).not.toBeNull();
    });
    expect(screen.queryByRole("button", { name: "Nouveau jeton" })).toBeNull();
  });

  it("keeps both of two quick unticks", async () => {
    const { repository } = await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: { browserPreview: false },
    });
    fireEvent.change(screen.getByLabelText("Nom du client"), { target: { value: "Claude" } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter le client" }));
    await screen.findByText("Ce que ce client peut lire");

    fireEvent.click(screen.getByLabelText("Métriques du jour"));
    fireEvent.click(screen.getByLabelText("Objectifs annuels"));

    await waitFor(async () => {
      const [client] = await repository.listAssistantClients();
      expect(client.readSections).toEqual(["names", "tasks", "reviews"]);
    });
  });

  it("suspends the assistant", async () => {
    const { repository } = await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: { browserPreview: false },
    });

    fireEvent.click(screen.getByLabelText(/Suspendre l'assistant/));

    await waitFor(async () => {
      expect((await repository.getSettings()).assistantPaused).toBe(true);
    });
  });

  it("offers a retry when the endpoint failed to start, and saving also retries", async () => {
    const retry = vi.fn();
    await renderWithApp(<LlmBridgeSection />, {
      contextOverrides: {
        browserPreview: false,
        settings: { ...defaultAppSettings(), llmBridgeEnabled: true },
        llmBridgeStatus: { state: "error", message: "port pris" },
        retryLlmBridge: retry,
      },
    });
    expect(screen.getByText("Erreur : port pris")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(retry).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Enregistrer la connexion LLM" }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(2));
  });
});
