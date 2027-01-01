import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { notifyGtdExternalChange } from "../../app/gtd-external-change";
import { normalizeYearPlan } from "../../domain/commitments";
import { applyDefinitionSettings } from "../../domain/definitions";
import { createEmptyDailyEntry, updatePrinciple } from "../../domain/daily-entry";
import { prioritiesFor } from "../../domain/priorities";
import { defaultAppSettings } from "../../domain/settings";
import type { AppSettings, DailyEntry } from "../../domain/types";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { AiTrialsCard } from "./AiTrialsCard";
import { CommitmentPeriodCard } from "./CommitmentPeriodCard";
import { CommitmentsCard } from "./CommitmentsCard";
import { ResponsibilitiesCard } from "./ResponsibilitiesCard";
import { TomorrowPriorities } from "./TomorrowPriorities";

const settings: AppSettings = {
  ...defaultAppSettings(),
  yearPlans: {
    "2027": normalizeYearPlan({
      reviewQuestions: ["Une question ?"],
      frictionTags: ["fatigue"],
      adherenceTargets: [70],
      commitments: [
        {
          id: "first",
          label: "D'abord",
          when: "au réveil",
          dimension: "spirituelle",
          keys: ["ecriture"],
          implies: ["priereDuMatin"],
        },
        {
          id: "close",
          label: "Finir",
          when: "le soir",
          dimension: "spirituelle",
          keys: ["priereDuSoir", "apprentissage"],
        },
      ],
      aims: [{ key: "priereDuSoir", months: [3] }],
      budget: [
        { id: "job", label: "Emploi", hours: 70, kind: "work", confirmed: true },
        { id: "life", label: "Vie", hours: 97.5, kind: "life" },
      ],
    }),
  },
};
const contextOverrides = { settings, calendarDay: "2027-01-04" };

const Card = ({ initial, seen }: { initial: DailyEntry; seen: (entry: DailyEntry) => void }) => {
  const [entry, setEntry] = useState(initial);
  return (
    <CommitmentsCard
      entry={entry}
      save={async (update) => {
        const next = update(entry);
        seen(next);
        setEntry(next);
      }}
    />
  );
};
const renderCard = async (repository = new MemoryRepository()) => {
  let latest = createEmptyDailyEntry("2027-01-04");
  await renderWithApp(
    <Card
      initial={latest}
      seen={(entry) => {
        latest = entry;
      }}
    />,
    { repository, contextOverrides },
  );
  return () => latest;
};
const tap = (group: string, name: string) =>
  fireEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));

describe("today's commitments", () => {
  it("shows nothing without a plan", async () => {
    await renderWithApp(
      <CommitmentsCard entry={createEmptyDailyEntry("2026-12-30")} save={async () => undefined} />,
      { contextOverrides },
    );
    expect(screen.queryByText("Mes engagements du jour")).not.toBeInTheDocument();
  });

  it("starts without a score, and one tap answers the principle and what it implies", async () => {
    const entry = await renderCard();
    expect(screen.getByText("Aucune entrée pour l'instant")).toBeInTheDocument();
    tap("D'abord", "Oui");
    expect(entry().principleChecks).toMatchObject({ ecriture: true, priereDuMatin: true });
    // The evening is not due yet: it lowers neither figure.
    expect(screen.getAllByText("100% (1 sur 1)")).toHaveLength(2);
    // The same tap again takes it back.
    tap("D'abord", "Oui");
    expect(entry().principleChecks.ecriture).toBeNull();
  });

  it("meets the evening when the second part does not apply, and asks why", async () => {
    const entry = await renderCard();
    tap("Prière du soir", "Oui");
    tap("Apprentissage", "Sans objet");
    expect(screen.getByText("Tenu")).toBeInTheDocument();
    const why = screen.getByLabelText("Pourquoi « Apprentissage » est sans objet");
    fireEvent.change(why, { target: { value: "voyage" } });
    fireEvent.blur(why);
    expect(entry().principleDetails?.apprentissage).toEqual({
      notApplicable: true,
      reason: "voyage",
    });
  });

  it("never turns a principle marked as not applicable into a yes", async () => {
    const entry = await renderCard();
    tap("Prière du soir", "Oui");
    tap("Apprentissage", "Non");
    tap("D'abord", "Oui");
    expect(entry().principleChecks.priereDuMatin).toBe(true);

    const skipped = updatePrinciple(
      createEmptyDailyEntry("2027-01-04"),
      "priereDuMatin",
      "not_applicable",
    );
    let saved = skipped;
    await renderWithApp(
      <Card
        initial={skipped}
        seen={(next) => {
          saved = next;
        }}
      />,
      { contextOverrides },
    );
    const groups = screen.getAllByRole("group", { name: "D'abord" });
    fireEvent.click(within(groups[groups.length - 1]).getByRole("button", { name: "Oui" }));
    expect(saved.principleChecks.priereDuMatin).toBeNull();
    expect(saved.principleDetails?.priereDuMatin).toEqual({ notApplicable: true });
  });

  it("implies the others only when the commitment itself is kept", async () => {
    const implied = {
      ...settings.yearPlans["2027"].commitments[0],
      implies: ["priereDuMatin" as const, "respectTrc" as const],
    };
    const plan = { ...settings.yearPlans["2027"], commitments: [implied] };
    let saved = createEmptyDailyEntry("2027-01-04");
    await renderWithApp(
      <Card
        initial={saved}
        seen={(next) => {
          saved = next;
        }}
      />,
      {
        contextOverrides: {
          ...contextOverrides,
          settings: { ...settings, yearPlans: { "2027": { ...plan, commitments: [implied] } } },
        },
      },
    );
    tap("D'abord", "Non");
    tap("Prière du matin", "Oui");
    expect(saved.principleChecks.priereDuMatin).toBe(true);
    expect(saved.principleChecks.respectTrc).toBeNull();
  });

  it("does not call a scheduled priority done", async () => {
    const repository = new MemoryRepository();
    const task = await repository.createTask({
      title: "Appeler",
      bucket: "scheduled",
      scheduledFor: "2027-01-04T12:00:00.000Z",
    });
    await renderWithApp(
      <CommitmentsCard entry={createEmptyDailyEntry("2027-01-04")} save={async () => undefined} />,
      {
        repository,
        contextOverrides: {
          ...contextOverrides,
          settings: { ...settings, todayPriorities: { date: "2027-01-04", taskIds: [task.id] } },
        },
      },
    );
    expect(await screen.findByText("Appeler")).toBeInTheDocument();
    expect(screen.queryByText(/priorités du jour sont faites/)).not.toBeInTheDocument();
  });

  it("after a miss asks when to start again, and never picks a cause", async () => {
    const entry = await renderCard();
    tap("D'abord", "Non");
    expect(entry().principleDetails?.ecriture?.friction).toBeUndefined();
    const resume = screen.getByLabelText("Quand je reprends : D'abord");
    fireEvent.change(resume, { target: { value: "demain au réveil" } });
    fireEvent.blur(resume);
    fireEvent.click(screen.getByText("fatigue"));
    expect(entry().principleDetails?.ecriture).toMatchObject({
      resume: "demain au réveil",
      friction: ["fatigue"],
    });
    expect(screen.getByText(/Prochaine occasion : aujourd'hui, Finir/)).toBeInTheDocument();
    expect(screen.queryByText(/manques de suite/)).not.toBeInTheDocument();
  });

  it("recalls yesterday's restart, and after two misses suggests a smaller step", async () => {
    const repository = new MemoryRepository();
    await repository.patchDailyEntry("2027-01-03", {
      principleChecks: { ecriture: false },
      principleDetails: { ecriture: { resume: "au réveil" } },
    });
    await renderCard(repository);
    expect(
      await screen.findByText("D'abord : tu avais choisi de reprendre « au réveil »."),
    ).toBeInTheDocument();
    tap("D'abord", "Non");
    expect(screen.getByText(/2 manques de suite/)).toBeInTheDocument();
  });
});

describe("tomorrow's priorities", () => {
  const open = async (picked: Partial<AppSettings>, repository: MemoryRepository) => {
    await repository.updateSettings(() => ({ ...settings, ...picked }));
    const saved = await repository.getSettings();
    await renderWithApp(<TomorrowPriorities date="2027-01-04" />, {
      repository,
      contextOverrides: { ...contextOverrides, settings: saved },
    });
  };

  it("keeps today's picks before planning the next day in their place", async () => {
    const repository = new MemoryRepository();
    const task = await repository.createTask({ title: "Demain", bucket: "next_action" });
    await open({ upcomingPriorities: { date: "2027-01-04", taskIds: ["a"] } }, repository);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Demain/ }));
    await waitFor(async () => {
      const next = await repository.getSettings();
      expect(prioritiesFor(next, "2027-01-05")).toEqual([task.id]);
      expect(prioritiesFor(next, "2027-01-04")).toEqual(["a"]);
    });
  });

  it("follows a task finished elsewhere while it is open", async () => {
    const repository = new MemoryRepository();
    const ids: string[] = [];
    for (const title of ["Un", "Deux", "Trois", "Quatre"]) {
      ids.push((await repository.createTask({ title, bucket: "next_action" })).id);
    }
    await open(
      { upcomingPriorities: { date: "2027-01-05", taskIds: ids.slice(0, 3) } },
      repository,
    );
    expect(await screen.findByRole("checkbox", { name: "Quatre" })).toBeDisabled();
    await repository.completeTask(ids[0]);
    act(() => notifyGtdExternalChange());
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Quatre" })).toBeEnabled());
  });

  it("asks before replacing the picks prepared for a later day", async () => {
    const repository = new MemoryRepository();
    const id = (await repository.createTask({ title: "Un", bucket: "next_action" })).id;
    await open({ upcomingPriorities: { date: "2027-01-07", taskIds: [id] } }, repository);
    expect(await screen.findByRole("checkbox", { name: "Un" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Choisir pour demain" }));
    expect(screen.getByRole("checkbox", { name: "Un" })).toBeEnabled();
  });

  it("frees the place of a pick that is no longer open", async () => {
    const repository = new MemoryRepository();
    const ids: string[] = [];
    for (const title of ["Un", "Deux", "Trois", "Quatre"]) {
      ids.push((await repository.createTask({ title, bucket: "next_action" })).id);
    }
    await repository.completeTask(ids[0]);
    await open(
      { upcomingPriorities: { date: "2027-01-05", taskIds: ids.slice(0, 3) } },
      repository,
    );
    const fourth = await screen.findByRole("checkbox", { name: "Quatre" });
    expect(fourth).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: /Deux \(principale\)/ })).toBeChecked();
    fireEvent.click(fourth);
    await waitFor(async () =>
      expect(prioritiesFor(await repository.getSettings(), "2027-01-05")).toEqual(ids.slice(1)),
    );
  });
});

describe("the week", () => {
  it("shows adherence with coverage, the aim and the questions", async () => {
    const repository = new MemoryRepository();
    const day = (date: string, done: boolean) =>
      updatePrinciple(
        updatePrinciple(createEmptyDailyEntry(date), "priereDuSoir", true),
        "apprentissage",
        done,
      );
    await repository.saveDailyEntry(day("2027-01-03", true));
    await repository.saveDailyEntry(day("2027-01-04", false));
    await renderWithApp(<CommitmentPeriodCard kind="week" start="2027-01-03" />, {
      repository,
      contextOverrides: { ...contextOverrides, calendarDay: "2027-01-05" },
    });
    const normalizer = (text: string) => text.replace(/\s+/g, " ");
    expect(await screen.findByText("50% (1 sur 2)", { normalizer })).toBeInTheDocument();
    expect(screen.getByText("50% (2 sur 4)", { normalizer })).toBeInTheDocument();
    expect(screen.getByText("provisoire · Cible : 70%", { normalizer })).toBeInTheDocument();
    expect(screen.getByText("2 sur 3")).toBeInTheDocument();
    expect(screen.getByText("Une question ?")).toBeInTheDocument();
  });

  it("shows the aims and questions of a plan without daily commitments", async () => {
    const plan = { ...settings.yearPlans["2027"], commitments: [] };
    await renderWithApp(<CommitmentPeriodCard kind="week" start="2027-01-03" />, {
      contextOverrides: {
        ...contextOverrides,
        settings: { ...settings, yearPlans: { "2027": plan } },
      },
    });
    expect(await screen.findByText("Une question ?")).toBeInTheDocument();
    expect(screen.queryByText("Engagements tenus")).not.toBeInTheDocument();
  });

  it("shows no aim on a principle hidden that year that no commitment reads", async () => {
    const aimsOnly = { ...settings.yearPlans["2027"], commitments: [] };
    const principles = { names: {}, order: [], added: [], hidden: ["priereDuSoir" as const] };
    const metrics = { names: {}, order: [], added: [], hidden: [] };
    const yearLists = { "2027": { principles, metrics } };
    applyDefinitionSettings(undefined, yearLists, "2027-01-04");
    try {
      await renderWithApp(<CommitmentPeriodCard kind="week" start="2027-01-03" />, {
        contextOverrides: {
          ...contextOverrides,
          settings: { ...settings, yearLists, yearPlans: { "2027": aimsOnly } },
        },
      });
      expect(await screen.findByText("Une question ?")).toBeInTheDocument();
      expect(screen.queryByText("Visées de la semaine")).not.toBeInTheDocument();
    } finally {
      applyDefinitionSettings(undefined);
    }
  });

  it("writes only the field you changed over what was saved elsewhere", async () => {
    const repository = new MemoryRepository();
    await renderWithApp(<ResponsibilitiesCard weekStart="2027-01-03" />, {
      repository,
      contextOverrides,
    });
    const planned = await screen.findByLabelText("Heures prévues : Emploi");
    await repository.patchWeeklyCommitment("2027-01-03", "job", { actualHours: 30, done: true });
    fireEvent.change(planned, { target: { value: "60" } });
    fireEvent.blur(planned);
    await waitFor(() => expect(screen.getByLabelText("Heures réelles : Emploi")).toHaveValue(30));
    expect(await repository.listWeeklyCommitments("2027-01-03")).toMatchObject([
      { plannedHours: 60, actualHours: 30, done: true },
    ]);
  });

  it("takes a week field that could not be saved back off the screen", async () => {
    const repository = new MemoryRepository();
    const patch = vi.spyOn(repository, "patchWeeklyCommitment");
    patch.mockRejectedValueOnce(new Error("disk"));
    await renderWithApp(<ResponsibilitiesCard weekStart="2027-01-03" />, {
      repository,
      contextOverrides,
    });
    const blocker = await screen.findByLabelText("Blocage : Emploi");
    fireEvent.change(blocker, { target: { value: "devis" } });
    fireEvent.blur(blocker);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(blocker).toHaveValue(""));

    // Another field that saves does not say the first one did.
    const planned = screen.getByLabelText("Heures prévues : Emploi");
    fireEvent.change(planned, { target: { value: "60" } });
    fireEvent.blur(planned);
    await waitFor(async () =>
      expect(await repository.listWeeklyCommitments("2027-01-03")).toHaveLength(1),
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.change(blocker, { target: { value: "devis" } });
    fireEvent.blur(blocker);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("records one AI task however fast you tap, and keeps the draft when saving fails", async () => {
    const repository = new MemoryRepository();
    const saveAiTrial = vi.spyOn(repository, "saveAiTrial");
    saveAiTrial.mockRejectedValueOnce(new Error("disk"));
    await renderWithApp(<AiTrialsCard weekStart="2027-01-03" />, {
      repository,
      contextOverrides,
    });
    const category = screen.getByLabelText("Catégorie de tâche");
    fireEvent.change(category, { target: { value: "tests" } });
    const add = screen.getByRole("button", { name: "Ajouter la tâche" });
    fireEvent.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent("Rien n'a été enregistré");
    expect(category).toHaveValue("tests");

    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect(category).toHaveValue(""));
    expect(saveAiTrial).toHaveBeenCalledTimes(2);
    expect(await repository.listAiTrials("2027-01-03", "2027-01-03")).toHaveLength(1);
  });

  it("warns about an overloaded week, and lighter hours are kept for that week only", async () => {
    const repository = new MemoryRepository();
    await renderWithApp(<ResponsibilitiesCard weekStart="2027-01-03" />, {
      repository,
      contextOverrides,
    });
    expect(screen.getByRole("status")).toHaveTextContent("0,5 h libres");
    const planned = await screen.findByLabelText("Heures prévues : Emploi");
    fireEvent.change(planned, { target: { value: "60" } });
    fireEvent.blur(planned);
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    await waitFor(async () =>
      expect(await repository.listWeeklyCommitments("2027-01-03")).toMatchObject([
        { lineId: "job", plannedHours: 60, done: null },
      ]),
    );
    expect(await repository.listWeeklyCommitments("2027-01-10")).toEqual([]);
  });

  it("keeps a negative AI result", async () => {
    await renderWithApp(<AiTrialsCard weekStart="2027-01-03" />, { contextOverrides });
    const fill = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill("Catégorie de tâche", "tests");
    fill("Minutes estimées à la main", "60");
    fill("Minutes de travail réelles (préparation, revue, reprise)", "75");
    fireEvent.click(screen.getByRole("button", { name: "Ajouter la tâche" }));
    expect(await screen.findByText("-15 min")).toBeInTheDocument();
    expect(screen.getByText(/1 tâche sur quatre semaines, -15 min/)).toBeInTheDocument();
  });
});
