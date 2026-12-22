import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssistantDecisions } from "../components/assistant/AssistantDecisions";
import type { AssistantClient, AssistantRequest } from "../domain/assistant/types";
import { getTodayDate } from "../lib/date";
import { MemoryRepository } from "../lib/storage/memory-repository";
import { renderWithApp } from "../test/test-utils";
import { AssistantPage } from "./AssistantPage";

const client = (preset: AssistantClient["preset"]): AssistantClient => ({
  id: "assistant-client:test",
  name: "Routine",
  preset,
  tokenHash: "hash",
  scopes: ["tasks"],
  readSections: ["names", "tasks"],
  createdAt: new Date().toISOString(),
  lastUsedAt: null,
  revokedAt: null,
});

/** A `loop` proposes changes to existing tasks; its Inbox additions apply at once. */
const seed = async () => {
  const repository = new MemoryRepository();
  await repository.initialize();
  await repository.saveAssistantClient(client("loop"));
  await repository.updateSettings((current) => ({ ...current, assistantLoopsEnabled: true }));
  const run = await repository.startAssistantRun({
    clientId: "assistant-client:test",
    kind: "evening",
    scopeKey: getTodayDate(),
  });
  const submit = (key: string, request: AssistantRequest) =>
    repository.submitAssistantAction({
      runId: run.id,
      clientId: "assistant-client:test",
      idempotencyKey: key,
      reason: `Raison ${key}`,
      request,
    });
  const propose = async (title: string) => {
    const task = await repository.createTask({ title, bucket: "next_action" });
    await submit(`complete ${title}`, {
      type: "complete_task",
      taskId: task.id,
      expectedUpdatedAt: task.updatedAt,
    });
    return task;
  };
  const find = async (id: string) => {
    const tasks = await repository.listTasks({ includeCompleted: true });
    return tasks.find((task) => task.id === id);
  };
  return { repository, submit, propose, find };
};

const card = (name: RegExp) => screen.findByRole("article", { name });

describe("AssistantPage", () => {
  it("says so when there is nothing to decide, done or configured", async () => {
    await renderWithApp(<AssistantPage />);

    expect(await screen.findByText("Rien à décider.")).toBeTruthy();
    expect(screen.getByText("Rien n'a encore été fait.")).toBeTruthy();
    expect(screen.getByText("Aucune trace.")).toBeTruthy();
    expect(screen.getByText("Aucun client n'est configuré.")).toBeTruthy();
  });

  it("offers to reload when the journal cannot be read", async () => {
    const repository = new MemoryRepository();
    await repository.initialize();
    repository.listAssistantActions = () => Promise.reject(new Error("no"));

    await renderWithApp(<AssistantPage />, { repository });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Impossible de charger le journal",
    );
  });

  it("shows what would change and why, then applies it on A", async () => {
    const { repository, propose, find } = await seed();
    const task = await propose("Envoyer");
    await renderWithApp(<AssistantPage />, { repository });

    const proposal = await card(/Terminer une tâche : Envoyer/);
    expect(within(proposal).getByText("Raison complete Envoyer")).toBeTruthy();
    expect(within(proposal).getByText("terminée")).toBeTruthy();
    expect(within(proposal).queryByRole("button", { name: "Modifier" })).toBeNull();

    proposal.focus();
    fireEvent.keyDown(proposal, { key: "a" });

    await waitFor(async () => expect((await find(task.id))?.status).toBe("completed"));
    expect(await screen.findByText("Rien à décider.")).toBeTruthy();
  });

  it("moves between cards with the arrows and refuses with a reason", async () => {
    const { repository, propose, find } = await seed();
    await propose("Première");
    const second = await propose("Seconde");
    await renderWithApp(<AssistantPage />, { repository });

    const newest = await card(/: Seconde/);
    const oldest = await card(/: Première/);
    newest.focus();
    fireEvent.keyDown(newest, { key: "ArrowDown" });
    expect(document.activeElement).toBe(oldest);
    fireEvent.keyDown(oldest, { key: "ArrowUp" });
    expect(document.activeElement).toBe(newest);

    fireEvent.keyDown(newest, { key: "r" });
    fireEvent.click(within(newest).getByRole("button", { name: "Pas maintenant" }));

    await waitFor(async () => {
      const [refused] = await repository.listAssistantActions({ status: ["dismissed"] });
      expect(refused.decisionReason).toBe("not_now");
    });
    expect((await find(second.id))?.status).toBe("active");
  });

  it("accepts a whole group at once", async () => {
    const { repository, propose, find } = await seed();
    const first = await propose("Une");
    const second = await propose("Deux");
    await renderWithApp(<AssistantPage />, { repository });

    fireEvent.click(await screen.findByRole("button", { name: "Tout accepter" }));

    await waitFor(async () => {
      expect((await find(first.id))?.status).toBe("completed");
      expect((await find(second.id))?.status).toBe("completed");
    });
  });

  it("warns when the task changed, then accepts the current one", async () => {
    const { repository, propose, find } = await seed();
    const task = await propose("Relire");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await repository.saveTask({ ...task, notes: "changé" });
    await renderWithApp(<AssistantPage />, { repository });

    const proposal = await card(/: Relire/);
    fireEvent.click(within(proposal).getByRole("button", { name: "Accepter" }));
    expect(await within(proposal).findByText(/a changé depuis la proposition/)).toBeTruthy();
    expect((await find(task.id))?.status).toBe("active");

    // Neither the key nor "Tout accepter" confirms what has not been read.
    proposal.focus();
    fireEvent.keyDown(proposal, { key: "a" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await find(task.id))?.status).toBe("active");

    fireEvent.click(
      within(proposal).getByRole("button", { name: "Accepter avec les valeurs actuelles" }),
    );
    await waitFor(async () => expect((await find(task.id))?.status).toBe("completed"));
  });

  it("accepts an edited version", async () => {
    const { repository, submit } = await seed();
    await submit("add", { type: "add_task", task: { title: "Appeler", bucket: "next_action" } });
    await renderWithApp(<AssistantPage />, { repository });

    const proposal = await card(/Ajouter dans une liste : Appeler/);
    fireEvent.click(within(proposal).getByRole("button", { name: "Modifier" }));
    fireEvent.change(within(proposal).getByLabelText("Titre"), {
      target: { value: "Appeler demain" },
    });
    fireEvent.click(
      within(proposal).getByRole("button", { name: "Accepter avec mes changements" }),
    );

    await waitFor(async () => {
      expect(await repository.listTasks()).toMatchObject([
        { title: "Appeler demain", bucket: "next_action" },
      ]);
    });
  });

  it("undoes what was done, and names what changed when it cannot", async () => {
    const { repository, submit } = await seed();
    await submit("one", { type: "add_task", task: { title: "Gardée" } });
    await submit("two", { type: "add_task", task: { title: "Retirée" } });
    const kept = (await repository.listTasks()).find((task) => task.title === "Gardée");
    if (!kept) throw new Error("missing");
    await repository.saveTask({ ...kept, title: "Renommée" });
    await renderWithApp(<AssistantPage />, { repository });

    fireEvent.click(await screen.findByRole("button", { name: "Annuler toute la passe" }));

    expect(await screen.findByText("Modifié depuis : rien n'a été annulé.")).toBeTruthy();
    expect(screen.getByText("Titre : maintenant « Renommée »")).toBeTruthy();
    await waitFor(async () => {
      expect((await repository.listTasks()).map((task) => task.title)).toEqual(["Renommée"]);
    });
  });

  it("keeps what you typed when the task changed under the form", async () => {
    const { repository, submit, find } = await seed();
    const task = await repository.createTask({ title: "Planifier", bucket: "next_action" });
    await submit("rename", {
      type: "update_task",
      taskId: task.id,
      expectedUpdatedAt: task.updatedAt,
      changes: { title: "Planifier la semaine" },
    });
    await renderWithApp(<AssistantPage />, { repository });

    const proposal = await card(/: Planifier/);
    proposal.focus();
    fireEvent.keyDown(proposal, { key: "e" });
    const title = within(proposal).getByLabelText("Titre");
    expect(document.activeElement).toBe(title);
    fireEvent.change(title, { target: { value: "Mon titre" } });
    // The open form ignores the card's shortcuts.
    proposal.focus();
    fireEvent.keyDown(proposal, { key: "a" });

    await new Promise((resolve) => setTimeout(resolve, 5));
    await repository.saveTask({ ...task, notes: "ajoutée ailleurs" });
    fireEvent.click(
      within(proposal).getByRole("button", { name: "Accepter avec mes changements" }),
    );
    expect(await within(proposal).findByText(/a changé depuis la proposition/)).toBeTruthy();
    expect((within(proposal).getByLabelText("Titre") as HTMLInputElement).value).toBe("Mon titre");

    fireEvent.click(
      within(proposal).getByRole("button", { name: "Accepter avec mes changements" }),
    );
    await waitFor(async () => {
      expect(await find(task.id)).toMatchObject({
        title: "Mon titre",
        notes: "ajoutée ailleurs",
      });
    });
  });

  it("moves the focus to the next card after a decision", async () => {
    const { repository, propose } = await seed();
    await propose("Première");
    await propose("Seconde");
    await renderWithApp(<AssistantPage />, { repository });

    const newest = await card(/: Seconde/);
    const oldest = await card(/: Première/);
    newest.focus();
    fireEvent.keyDown(newest, { key: "a" });

    await waitFor(() => expect(document.activeElement).toBe(oldest));
  });

  it("shows the day's proposals on Today and nothing when none waits", async () => {
    const { repository, propose } = await seed();
    const empty = await renderWithApp(<AssistantDecisions date="2000-01-01" />, { repository });
    expect(empty.container.textContent).toBe("");
    empty.unmount();

    await propose("Ranger");
    await renderWithApp(<AssistantDecisions date={getTodayDate()} />, { repository });

    expect(await card(/: Ranger/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Tout voir" })).toBeTruthy();
  });

  it("shows a drafted note with what it replaces, and applies your edited text", async () => {
    const { repository, submit } = await seed();
    const date = getTodayDate();
    await repository.patchDailyEntry(date, { tomorrowFocus: "Ancien focus" });
    await submit("focus", {
      type: "draft_note",
      target: { review: "daily", date, field: "tomorrowFocus" },
      text: "Nouveau focus",
    });
    await renderWithApp(<AssistantPage />, { repository });

    const proposal = await card(/: Focus de demain/);
    expect(within(proposal).getByText("Nouveau focus")).toBeTruthy();
    expect(within(proposal).getByText("Remplacera : « Ancien focus »")).toBeTruthy();
    fireEvent.click(within(proposal).getByRole("button", { name: "Modifier" }));
    fireEvent.change(within(proposal).getByLabelText("Texte"), { target: { value: "Le mien" } });
    fireEvent.click(
      within(proposal).getByRole("button", { name: "Accepter avec mes changements" }),
    );

    await waitFor(async () => {
      expect((await repository.getDailyEntry(date))?.tomorrowFocus).toBe("Le mien");
    });
  });

  it("saves the answers you give to its questions", async () => {
    const { repository, submit } = await seed();
    const date = getTodayDate();
    await submit("wrote", {
      type: "ask_question",
      date,
      about: { kind: "principle", key: "ecriture" },
      question: "As-tu écrit ?",
    });
    await submit("pushups", {
      type: "ask_question",
      date,
      about: { kind: "metric", key: "pushups" },
      question: "Combien de pompes ?",
    });
    await renderWithApp(<AssistantPage />, { repository });

    const principle = (await screen.findByText("As-tu écrit ?")).closest("article") as HTMLElement;
    fireEvent.click(within(principle).getByRole("button", { name: "Oui" }));
    await waitFor(async () => {
      expect((await repository.getDailyEntry(date))?.principleChecks.ecriture).toBe(true);
    });

    const metric = (await screen.findByText("Combien de pompes ?")).closest(
      "article",
    ) as HTMLElement;
    fireEvent.change(within(metric).getByRole("spinbutton"), { target: { value: "25" } });
    fireEvent.click(within(metric).getByRole("button", { name: "Répondre" }));
    await waitFor(async () => {
      expect((await repository.getDailyEntry(date))?.metrics.pushups).toBe(25);
    });
  });

  it("shows a budget change by its transaction and applies it once accepted", async () => {
    const { repository, submit } = await seed();
    await repository.updateSettings((current) => ({ ...current, financeEnabled: true }));
    const stamp = new Date().toISOString();
    await repository.saveFinanceCategory({
      id: "cat:food",
      name: "Épicerie",
      parentId: null,
      kind: "expense",
      archived: false,
      isSystem: false,
      defersToNextMonth: false,
      sortOrder: 0,
      createdAt: stamp,
      updatedAt: stamp,
    });
    await repository.saveFinanceTransaction({
      id: "txn:a",
      accountId: "account:a",
      postedDate: getTodayDate(),
      amountMinor: -2_500,
      currency: "CAD",
      descriptionRaw: "raw",
      descriptionOriginal: null,
      merchantKey: "MARCHE TEST",
      merchantDisplay: "Marché test",
      categoryId: "fincat:non-categorise",
      categorySource: "default",
      categoryConfidence: null,
      categorizedAt: null,
      personId: null,
      notes: null,
      labelsJson: null,
      pending: false,
      isTransfer: false,
      transferGroupId: null,
      excludedFromBudget: false,
      excludedFromReports: false,
      hasSplits: false,
      importBatchId: null,
      dedupeHash: "hash",
      sourceRowJson: "{}",
      createdAt: stamp,
      updatedAt: stamp,
    });
    await submit("categorize", {
      type: "categorize_transaction",
      transactionId: "txn:a",
      categoryId: "cat:food",
    });
    await renderWithApp(<AssistantPage />, { repository });

    const proposal = await card(/Marché test/);
    expect(within(proposal).getByText("Catégorie : Épicerie")).toBeTruthy();
    fireEvent.click(within(proposal).getByRole("button", { name: /Accepter/ }));

    await waitFor(async () => {
      expect((await repository.getFinanceTransaction("txn:a"))?.categoryId).toBe("cat:food");
    });
  });

  it("suspends the assistant", async () => {
    const { repository } = await renderWithApp(<AssistantPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Suspendre l'assistant" }));

    await waitFor(async () => {
      expect((await repository.getSettings()).assistantPaused).toBe(true);
    });
  });
});
