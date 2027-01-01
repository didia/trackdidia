import { useEffect, useRef } from "react";
import type { EveningPreparation } from "../../app/use-evening-prep";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../../app/app-context";
import { useAnnounceTaskChanges } from "../../app/use-announce-task-changes";
import { useGtdWorkspace } from "../../app/use-gtd";
import type { EveningPrep } from "../../domain/assistant/evening-prep";
import { autoSuggestedMetricKeys } from "../../domain/daily-entry";
import type {
  DailyEntry,
  MetricKey,
  PrincipleAnswer,
  PrincipleKey,
  Task,
} from "../../domain/types";
import { GtdTaskList } from "../gtd/GtdTaskList";
import { MetricGrid } from "../MetricGrid";
import { PrincipleChecklist } from "../PrincipleChecklist";
import { SectionCard } from "../SectionCard";

interface FactsProps {
  entry: DailyEntry;
  metricKeys: MetricKey[];
  principleKeys: PrincipleKey[];
  onMetric: (key: MetricKey, value: number | null) => void;
  onPrinciple: (key: PrincipleKey, value: PrincipleAnswer) => void;
  evidence?: EveningPreparation["evidence"];
}

const Fields = ({
  entry,
  metricKeys,
  principleKeys,
  onMetric,
  onPrinciple,
  evidence,
}: FactsProps) => (
  <>
    {metricKeys.length > 0 ? (
      <MetricGrid
        entry={entry}
        keys={metricKeys}
        suggestionKeys={[...autoSuggestedMetricKeys]}
        suggestedValues={entry.suggestedMetrics}
        onChange={onMetric}
      />
    ) : null}
    {principleKeys.length > 0 ? (
      <PrincipleChecklist
        entry={entry}
        keys={principleKeys}
        suggestions={evidence}
        onChange={onPrinciple}
      />
    ) : null}
  </>
);

/** What the app already holds about the day, folded: there to check, not to fill. */
export const KnownFacts = ({ prep, ...fields }: FactsProps & { prep: EveningPrep | null }) => {
  const { t } = useTranslation("evening");
  // The fields need only the day's entry: they are there before, and without, the preparation.
  const { completed, focusSessions } = prep?.known ?? { completed: [], focusSessions: 0 };
  return (
    <SectionCard title={t("prep.known.title")}>
      <details className="answered-principles">
        <summary>
          {t("prep.known.summary", {
            facts: fields.metricKeys.length + fields.principleKeys.length,
            tasks: completed.length,
            focus: focusSessions,
          })}
        </summary>
        {completed.length > 0 ? (
          <ul className="prep-done">
            {completed.map((task) => (
              <li key={task.id}>{task.title}</li>
            ))}
          </ul>
        ) : null}
        <Fields {...fields} />
      </details>
    </SectionCard>
  );
};

export const MissingFacts = (fields: FactsProps) => {
  const { t } = useTranslation("evening");
  return (
    <SectionCard title={t("prep.missing.title")}>
      {fields.metricKeys.length + fields.principleKeys.length === 0 ? (
        <p className="empty-copy">{t("prep.missing.none")}</p>
      ) : (
        <Fields {...fields} />
      )}
    </SectionCard>
  );
};

/** What the day leaves open, with the usual task actions. */
export const OpenWork = ({ prep, onChanged }: { prep: EveningPrep; onChanged: () => void }) => {
  const { t } = useTranslation("evening");
  const { pomodoro } = useAppContext();
  const workspace = useGtdWorkspace();
  useAnnounceTaskChanges(workspace);
  // What is done to a task here announces nothing: the preparation is told to read again.
  const seenRef = useRef<Task[] | null>(null);
  useEffect(() => {
    if (workspace.loading) return;
    if (seenRef.current && seenRef.current !== workspace.tasks) onChanged();
    seenRef.current = workspace.tasks;
  }, [workspace.loading, workspace.tasks, onChanged]);
  if (workspace.loading) return null;
  // The workspace holds only open tasks, so what is handled here leaves the list at once.
  const open = (tasks: Task[]) =>
    tasks.flatMap(({ id }) => workspace.tasks.filter((task) => task.id === id));
  const groups = [
    { key: "unfinished" as const, tasks: open(prep.unfinished) },
    { key: "late" as const, tasks: open(prep.late) },
  ].filter((group) => group.tasks.length > 0);
  if (groups.length === 0 && prep.inboxCount === 0) return null;

  return (
    <SectionCard title={t("prep.open.title")}>
      {groups.map((group) => (
        <section key={group.key} className="today-tasks__group">
          <h3 className="schedule-section__title">{t(`prep.open.${group.key}`)}</h3>
          <GtdTaskList
            tasks={group.tasks}
            workspace={workspace}
            showBucket={false}
            onFocusPomodoro={async (taskId) => {
              await pomodoro.focusOnTask(taskId);
            }}
          />
        </section>
      ))}
      {prep.inboxCount > 0 ? (
        <p>
          <Link to="/inbox">{t("prep.open.inbox", { count: prep.inboxCount })}</Link>
        </p>
      ) : null}
    </SectionCard>
  );
};
