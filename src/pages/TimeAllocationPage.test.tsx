import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAppSettings } from "../domain/settings";
import type { AppSettings } from "../domain/types";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { TimeAllocationPage } from "./TimeAllocationPage";

// Far enough in the past to stay a "past" day whenever the suite runs.
const DATE = "2026-01-13";
const HEADERS = [
  "Date",
  "Time Spent (seconds)",
  "Number of People",
  "Activity",
  "Document",
  "Category",
  "Productivity",
];
const apiRow = (date: string, time: string, activity: string, document: string) => [
  `${date}T${time}:00`,
  300,
  1,
  activity,
  document,
  "General Software Development",
  2,
];

const fetchMock = vi.fn(async (url: string) => {
  const date = new URL(url).searchParams.get("restrict_begin") as string;
  return new Response(
    JSON.stringify({
      row_headers: HEADERS,
      rows: [
        apiRow(date, "09:00", "linear.app", "ATL-12 Sync engine"),
        apiRow(date, "09:05", "linear.app", "ATL-12 Sync engine"),
        apiRow(date, "09:10", "linear.app", "ATL-12 Sync engine"),
        apiRow(date, "11:00", "tool.example", "Unlabelled work"),
        apiRow(date, "11:05", "tool.example", "Unlabelled work"),
      ],
    }),
    { status: 200 },
  );
});

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const project = (id: string, title: string) => ({
  id,
  title,
  status: "active" as const,
  statusChangedAt: "2026-01-01T00:00:00.000Z",
  notes: "",
  contextIds: [],
  source: "manual" as const,
  sourceExternalId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const render = async ({
  route = `/temps?date=${DATE}`,
  settings = {},
}: {
  route?: string;
  settings?: Partial<AppSettings>;
} = {}) => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.saveProject(project("p-ic", "IC Coding"));
  await repository.saveProject(project("p-atlas", "Atlas"));
  await renderWithApp(<TimeAllocationPage />, {
    repository,
    route,
    contextOverrides: {
      settings: { ...defaultAppSettings(), rescuetimeApiKey: "test-key", ...settings },
    },
  });
  return { repository, user: userEvent.setup() };
};

const fill = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Remplir ma journée" }));
  return screen.findByRole("region", { name: "À vérifier" });
};

const blocks = () => screen.getByRole("region", { name: "Blocs proposés" });

describe("TimeAllocationPage", () => {
  it("points to Settings when the RescueTime key is missing", async () => {
    await render({ settings: { rescuetimeApiKey: "" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Aucune clé API RescueTime");
    expect(screen.getByRole("link", { name: "Ouvrir les paramètres" })).toHaveAttribute(
      "href",
      "/parametres?section=connexions",
    );
    expect(screen.getByRole("button", { name: "Remplir ma journée" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remplir la période" })).toBeDisabled();
  });

  it("previews the day, applies a correction as a rule and confirms it", async () => {
    const { repository, user } = await render();
    await repository.saveTimeAllocationRule({
      field: "domain",
      pattern: "linear.app",
      action: "assign",
      projectId: "p-ic",
    });
    const review = await fill(user);

    expect(within(blocks()).getByText("09:00 – 09:15")).toBeInTheDocument();
    expect(within(blocks()).getByText(/Règle \(domain: linear.app\)/)).toBeInTheDocument();
    expect(within(review).getByText("11:00 – 11:10")).toBeInTheDocument();
    expect(within(review).getByText(/Unlabelled work/)).toBeInTheDocument();
    // The review section comes before the proposed blocks.
    expect(review.compareDocumentPosition(blocks())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await expect(repository.listTimeEntries({ from: DATE, to: DATE })).resolves.toEqual([]);

    await user.click(
      within(review).getByRole("checkbox", { name: "Toujours appliquer cette règle" }),
    );
    await user.selectOptions(
      within(review).getByRole("combobox", { name: "Projet ou tâche pour 11:00 – 11:10" }),
      "p:p-atlas",
    );
    expect(within(review).getByRole("textbox", { name: "Valeur à reconnaître" })).toHaveValue(
      "tool.example",
    );
    await user.click(within(review).getByRole("button", { name: "Appliquer la règle" }));

    await waitFor(() => expect(within(blocks()).getByText("11:00 – 11:10")).toBeInTheDocument());
    expect(screen.getByText("Rien à vérifier.")).toBeInTheDocument();
    await waitFor(async () =>
      expect(await repository.listTimeAllocationRules()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: "domain",
            pattern: "tool.example",
            projectId: "p-atlas",
          }),
        ]),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Confirmer (2 blocs, 25 min)" }));
    expect(await screen.findByText("2 entrées créées.")).toBeInTheDocument();
    await expect(repository.listTimeEntries({ from: DATE, to: DATE })).resolves.toHaveLength(2);
    expect(
      await screen.findByRole("button", { name: "Annuler cette confirmation (2)" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Rien de nouveau à confirmer." })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Annuler cette confirmation (2)" }));
    await waitFor(async () =>
      expect(await repository.listTimeEntries({ from: DATE, to: DATE })).toEqual([]),
    );
    expect(
      await screen.findByRole("button", { name: "Confirmer (2 blocs, 25 min)" }),
    ).toBeEnabled();
  });

  it("applies a one-click choice and an ignore without saving a rule", async () => {
    const { repository, user } = await render();
    const review = await fill(user);
    await user.selectOptions(
      within(review).getByRole("combobox", { name: "Projet ou tâche pour 11:00 – 11:10" }),
      "p:p-atlas",
    );
    expect(within(blocks()).getByText("11:00 – 11:10")).toBeInTheDocument();

    const remaining = screen.getByRole("region", { name: "À vérifier" });
    await user.click(within(remaining).getByRole("button", { name: "Ignorer" }));
    expect(screen.getByText("Rien à vérifier.")).toBeInTheDocument();
    expect(screen.getByText("Ignoré par toi (sera enregistré)")).toBeInTheDocument();
    await expect(repository.listTimeAllocationRules()).resolves.toEqual([]);
  });

  it("starts the run when opened from a day view", async () => {
    await render({ route: `/temps?date=${DATE}&run=1` });
    expect(await screen.findByRole("region", { name: "À vérifier" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows a refused key and lets the day be retried", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("nope", { status: 401 }));
    const { user } = await render();
    await user.click(screen.getByRole("button", { name: "Remplir ma journée" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RescueTime a refusé la clé API");
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("region", { name: "À vérifier" })).toBeInTheDocument();
  });

  it("keeps the other days of a period when one fails", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("down", { status: 503 }));
    const { user } = await render();
    await user.click(screen.getByRole("button", { name: "Remplir la période" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(7));
    expect(await screen.findAllByRole("region", { name: "À vérifier" })).toHaveLength(6);
    expect(screen.getByRole("alert")).toHaveTextContent("503");
  });

  const confirmedEntry = (date: string) => ({
    date,
    startAt: `${date}T14:00:00.000Z`,
    endAt: `${date}T14:30:00.000Z`,
    projectId: "p-atlas",
    taskId: null,
    kind: "work" as const,
    reason: "manual" as const,
    reasonDetail: "",
    confidence: "high" as const,
    signals: {},
    evidence: null,
  });

  it("never offers to delete another day's entries while a date loads or answers late", async () => {
    const { repository } = await render();
    await repository.confirmTimeEntries([confirmedEntry(DATE)]);
    const list = repository.listTimeEntries.bind(repository);
    const pending = new Map<string, () => void>();
    vi.spyOn(repository, "listTimeEntries").mockImplementation(
      (range) =>
        new Promise((resolve) => {
          pending.set(range.from, () => resolve(list(range)));
        }),
    );
    const picker = screen.getByLabelText("Journée");
    const show = (date: string) => fireEvent.change(picker, { target: { value: date } });
    const answer = async (date: string) => {
      await act(async () => pending.get(date)?.());
    };

    show("2026-01-14");
    expect(screen.queryByRole("button", { name: /Supprimer l'entrée/ })).not.toBeInTheDocument();
    expect(screen.getByText("Chargement des entrées…")).toBeInTheDocument();

    // The older day answers last and must not come back.
    show(DATE);
    show("2026-01-14");
    await answer("2026-01-14");
    await answer(DATE);
    expect(screen.getByText("Aucune entrée confirmée.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Supprimer l'entrée/ })).not.toBeInTheDocument();
  });

  it("freezes corrections while a confirmation is being saved", async () => {
    const { repository, user } = await render();
    const review = await fill(user);
    const choice = within(review).getByRole("combobox", {
      name: "Projet ou tâche pour 11:00 – 11:10",
    });
    await user.selectOptions(choice, "p:p-atlas");
    const confirm = repository.confirmTimeEntries.bind(repository);
    let release = () => {};
    vi.spyOn(repository, "confirmTimeEntries").mockImplementation(
      (drafts) =>
        new Promise((resolve) => {
          release = () => resolve(confirm(drafts));
        }),
    );

    await user.click(screen.getByRole("button", { name: /^Confirmer/ }));
    for (const control of within(blocks()).getAllByRole("combobox")) {
      expect(control).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Annuler mes corrections" })).toBeDisabled();

    await act(async () => release());
    expect(await screen.findByText(/entrées? créées?/)).toBeInTheDocument();
  });

  it("ignores a retry that answers after a newer run", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("down", { status: 503 }));
    const { user } = await render();
    await user.click(screen.getByRole("button", { name: "Remplir ma journée" }));
    await screen.findByRole("button", { name: "Réessayer" });

    let release = () => {};
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response("down", { status: 503 }));
        }),
    );
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    await fill(user);

    await act(async () => release());
    expect(screen.getByRole("region", { name: "À vérifier" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("evaluates the engine against confirmed days", async () => {
    const { user } = await render();
    await user.click(screen.getByRole("button", { name: "Évaluer le moteur" }));
    expect(await screen.findByText("Aucune journée confirmée à comparer.")).toBeInTheDocument();
  });
});
