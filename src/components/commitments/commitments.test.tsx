import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { normalizeYearPlan } from "../../domain/commitments";
import { createEmptyDailyEntry, updatePrinciple } from "../../domain/daily-entry";
import { defaultAppSettings } from "../../domain/settings";
import type { AppSettings, DailyEntry } from "../../domain/types";
import { MemoryRepository } from "../../lib/storage/memory-repository";
import { renderWithApp } from "../../test/test-utils";
import { AiTrialsCard } from "./AiTrialsCard";
import { CommitmentPeriodCard } from "./CommitmentPeriodCard";
import { CommitmentsCard } from "./CommitmentsCard";
import { ResponsibilitiesCard } from "./ResponsibilitiesCard";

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
