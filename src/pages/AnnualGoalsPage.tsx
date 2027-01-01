import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { useSessionState } from "../app/use-session-state";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { useToast } from "../app/toast";
import { useHiddenIds } from "../app/use-hidden-ids";
import { useLatestRequest } from "../app/use-latest-request";
import { GoalPacingPanel } from "../components/GoalPacingPanel";
import { MonthInput } from "../components/MonthInput";
import { PersistedTextarea } from "../components/PersistedTextarea";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import {
  addAnnualGoalMilestone,
  annualGoalCadencePeriodOptions,
  annualGoalDimensions,
  annualGoalDirectionOptions,
  annualGoalMeasurementTypeOptions,
  annualGoalPrincipleOptions,
  annualGoalSourceOptions,
  annualGoalStatusOptions,
  annualGoalTrendOptions,
  createEmptyAnnualGoal,
  removeAnnualGoalMilestone,
  resetAnnualGoalMeasurementFields,
  setAnnualGoalProgressLogEntry,
  updateAnnualGoalEvaluation,
  updateAnnualGoalMilestone,
} from "../domain/annual-goals";
import {
  buildMonthKeysForYear,
  buildWeekPeriodKeysForYear,
} from "../domain/annual-goal-measurement";
import { getMonthKey } from "../domain/monthly-review";
import type {
  AppSettings,
  AnnualGoal,
  Project,
  AnnualGoalCadencePeriod,
  AnnualGoalDirection,
  AnnualGoalMeasurementType,
  AnnualGoalSnapshot,
  AnnualGoalStatus,
  GoalPacingItem,
  GoalPacingResult,
  PrincipleKey,
  AiProviderId,
} from "../domain/types";
import { withAiProvider } from "../lib/ai/gateway";
import { useRequestSettings } from "../app/use-request-settings";
import { resolveGoalPacingSnapshotInputs } from "../lib/ai/context/goal-pacing-snapshot";
import { loadLatestGoalPacing } from "../lib/ai/goal-pacing-loader";
import { GoalPacingService } from "../lib/ai/goal-pacing-service";
import { GatewayAiProvider } from "../lib/ai/structured-provider";
import { getTodayDate } from "../lib/date";
import { PageLoading } from "../components/PageLoading";

/** Whole numbers, except a weight: a kilogram is too coarse to see one move. */
const formatMaybeNumber = (
  value: number | null,
  goal: Pick<AnnualGoal, "unit" | "sourceId">,
  noneLabel: string,
): string => {
  if (value === null) return noneLabel;
  const shown =
    goal.sourceId === "health_weight_trend"
      ? value.toLocaleString("fr-CA", { maximumFractionDigits: 1 })
      : Math.round(value);
  return `${shown} ${goal.unit}`.trim();
};

const formatPercent = (value: number | null, noneLabel: string): string =>
  value === null ? noneLabel : `${Math.round(value * 100)}%`;

const AnnualGoalFields = ({
  goal,
  onChange,
  descriptionField,
}: {
  goal: AnnualGoal;
  onChange: (updater: (current: AnnualGoal) => AnnualGoal) => void;
  /** Rendered under the identity fields so the description sits next to the title. */
  descriptionField: ReactNode;
}) => {
  const { t } = useTranslation("goals");
  const set = <K extends keyof AnnualGoal>(key: K, value: AnnualGoal[K]) =>
    onChange((current) => ({ ...current, [key]: value }));

  const showSourceFields =
    goal.measurementType === "numeric" || goal.measurementType === "cumulative";

  return (
    <>
      <fieldset className="form-section">
        <legend>{t("card.sectionGoal")}</legend>
        <div className="form-section__grid">
          <label className="stacked-field form-section__wide">
            <span>{t("card.fields.title")}</span>
            <input value={goal.title} onChange={(event) => set("title", event.target.value)} />
          </label>
          <label className="stacked-field">
            <span>{t("card.fields.dimension")}</span>
            <select
              value={goal.dimension}
              onChange={(event) => set("dimension", event.target.value as AnnualGoal["dimension"])}
            >
              {annualGoalDimensions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="stacked-field">
            <span>{t("card.fields.status")}</span>
            <select
              value={goal.status}
              onChange={(event) => set("status", event.target.value as AnnualGoalStatus)}
            >
              {annualGoalStatusOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="stacked-field">
            <span>{t("card.fields.deadline")}</span>
            <input
              type="date"
              value={goal.deadline ?? ""}
              onChange={(event) => set("deadline", event.target.value || null)}
            />
          </label>
        </div>
        {descriptionField}
      </fieldset>

      <fieldset className="form-section">
        <legend>{t("card.sectionMeasure")}</legend>
        <div className="form-section__grid">
          <label className="stacked-field">
            <span>{t("card.fields.measurementType")}</span>
            <select
              value={goal.measurementType}
              onChange={(event) => {
                const nextType = event.target.value as AnnualGoalMeasurementType;
                onChange((current) => resetAnnualGoalMeasurementFields(current, nextType));
              }}
            >
              {annualGoalMeasurementTypeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {showSourceFields ? (
            <label className="stacked-field">
              <span>{t("card.fields.source")}</span>
              <select
                value={goal.sourceId ?? ""}
                onChange={(event) =>
                  set(
                    "sourceId",
                    event.target.value ? (event.target.value as AnnualGoal["sourceId"]) : null,
                  )
                }
              >
                <option value="">{t("card.sourceManualOption")}</option>
                {annualGoalSourceOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {goal.measurementType === "numeric" ? (
            <label className="stacked-field">
              <span>{t("card.fields.startingValue")}</span>
              <input
                type="number"
                value={goal.startingValue ?? ""}
                onChange={(event) =>
                  set(
                    "startingValue",
                    event.target.value.trim() === "" ? null : Number(event.target.value),
                  )
                }
              />
            </label>
          ) : null}

          {showSourceFields ? (
            <>
              <label className="stacked-field">
                <span>{t("card.fields.target")}</span>
                <input
                  type="number"
                  value={goal.targetValue ?? ""}
                  onChange={(event) =>
                    set(
                      "targetValue",
                      event.target.value.trim() === "" ? null : Number(event.target.value),
                    )
                  }
                />
              </label>
              <label className="stacked-field">
                <span>{t("card.fields.unit")}</span>
                <input value={goal.unit} onChange={(event) => set("unit", event.target.value)} />
              </label>
            </>
          ) : null}

          {goal.measurementType === "numeric" ? (
            <>
              <label className="stacked-field">
                <span>{t("card.fields.direction")}</span>
                <select
                  value={goal.direction ?? ""}
                  onChange={(event) =>
                    set(
                      "direction",
                      event.target.value ? (event.target.value as AnnualGoalDirection) : null,
                    )
                  }
                >
                  <option value="">{t("card.fields.directionAuto")}</option>
                  {annualGoalDirectionOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="stacked-field">
                <span>{t("card.fields.manualCurrent")}</span>
                <input
                  type="number"
                  value={goal.manualCurrentValue ?? ""}
                  onChange={(event) =>
                    set(
                      "manualCurrentValue",
                      event.target.value.trim() === "" ? null : Number(event.target.value),
                    )
                  }
                />
              </label>
            </>
          ) : null}

          {goal.measurementType === "recurring" ? (
            <>
              <label className="stacked-field">
                <span>{t("card.fields.cadenceTarget")}</span>
                <input
                  type="number"
                  value={goal.cadenceTarget ?? ""}
                  onChange={(event) =>
                    set(
                      "cadenceTarget",
                      event.target.value.trim() === "" ? null : Number(event.target.value),
                    )
                  }
                />
              </label>
              <label className="stacked-field">
                <span>{t("card.fields.cadencePeriod")}</span>
                <select
                  value={goal.cadencePeriod}
                  onChange={(event) =>
                    set("cadencePeriod", event.target.value as AnnualGoalCadencePeriod)
                  }
                >
                  {annualGoalCadencePeriodOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="stacked-field">
                <span>{t("card.fields.principle")}</span>
                <select
                  value={goal.principleKey ?? ""}
                  onChange={(event) =>
                    set(
                      "principleKey",
                      event.target.value ? (event.target.value as PrincipleKey) : null,
                    )
                  }
                >
                  <option value="">{t("card.principleNoneOption")}</option>
                  {annualGoalPrincipleOptions().map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
        </div>
      </fieldset>
    </>
  );
};

const AnnualGoalMeasurementReadout = ({
  goal,
  snapshot,
}: {
  goal: AnnualGoal;
  snapshot: AnnualGoalSnapshot | undefined;
}) => {
  const { t } = useTranslation("goals");
  if (!snapshot) {
    return null;
  }

  const { measurement } = snapshot;

  if (goal.measurementType === "binary") {
    return (
      <div className="weekly-overview-grid">
        <article className="status-card">
          <span>{t("card.metrics.current")}</span>
          <strong>
            {goal.status === "achieved"
              ? t("card.metrics.binaryAchieved")
              : t("card.metrics.binaryNotAchieved")}
          </strong>
        </article>
        <article className="status-card">
          <span>{t("milestones.title")}</span>
          <strong>
            {t("milestones.completedCount", {
              completed: measurement.milestonesCompleted,
              total: measurement.milestonesTotal,
            })}
          </strong>
        </article>
      </div>
    );
  }

  if (goal.measurementType === "cumulative") {
    return (
      <div className="weekly-overview-grid">
        <article className="status-card">
          <span>{t("card.metrics.progress")}</span>
          <strong>
            {t("card.metrics.cumulativeProgress", {
              current: snapshot.currentValue === null ? "—" : Math.round(snapshot.currentValue),
              target: goal.targetValue ?? "—",
              unit: goal.unit,
            })}
          </strong>
        </article>
      </div>
    );
  }

  if (goal.measurementType === "recurring") {
    return (
      <div className="weekly-overview-grid">
        <article className="status-card">
          <span>{t("card.fields.cadenceTarget")}</span>
          <strong>
            {t("card.metrics.recurringThisPeriod", {
              count: measurement.currentPeriodCount ?? 0,
              target: measurement.cadenceTarget ?? 0,
            })}
          </strong>
        </article>
        <article className="status-card">
          <span>{t("card.metrics.adherence")}</span>
          <strong>{formatPercent(measurement.adherenceRatio, t("format.none"))}</strong>
        </article>
        <article className="status-card">
          <span>{t("card.metrics.streak")}</span>
          <strong>{measurement.currentStreak}</strong>
        </article>
      </div>
    );
  }

  return (
    <div className="weekly-overview-grid">
      <article className="status-card">
        <span>{t("card.fields.startingValue")}</span>
        <strong>{formatMaybeNumber(goal.startingValue, goal, t("format.none"))}</strong>
      </article>
      <article className="status-card">
        <span>{t("card.metrics.current")}</span>
        <strong>{formatMaybeNumber(snapshot.currentValue, goal, t("format.none"))}</strong>
      </article>
      <article className="status-card">
        <span>{t("card.fields.target")}</span>
        <strong>{formatMaybeNumber(goal.targetValue, goal, t("format.none"))}</strong>
      </article>
      <article className="status-card">
        <span>{t("card.metrics.progress")}</span>
        <strong>{formatPercent(snapshot.progressRatio, t("format.none"))}</strong>
      </article>
    </div>
  );
};

const CumulativeLogEditor = ({
  goal,
  year,
  snapshot,
  onLogChange,
}: {
  goal: AnnualGoal;
  year: number;
  snapshot: AnnualGoalSnapshot | undefined;
  onLogChange: (periodKey: string, value: number | null) => void;
}) => {
  const { t } = useTranslation("goals");
  const monthKeys = buildMonthKeysForYear(year);

  return (
    <div className="goal-card__progress">
      {monthKeys.map((monthKey) => {
        const runningPoint = snapshot?.monthlyProgress.find((point) => point.monthKey === monthKey);
        return (
          <article key={monthKey} className="goal-progress-pill">
            <span>{monthKey.slice(5)}</span>
            <input
              aria-label={`${t("log.increment")} ${monthKey}`}
              type="number"
              key={`${goal.id}-${goal.updatedAt}-${monthKey}`}
              defaultValue={goal.progressLog[monthKey] ?? ""}
              onBlur={(event) => {
                const raw = event.target.value.trim();
                onLogChange(monthKey, raw === "" ? null : Number(raw));
              }}
            />
            <small>
              {runningPoint?.value == null ? t("format.none") : Math.round(runningPoint.value)}
            </small>
          </article>
        );
      })}
    </div>
  );
};

const RecurringLogEditor = ({
  goal,
  year,
  snapshot,
  onLogChange,
}: {
  goal: AnnualGoal;
  year: number;
  snapshot: AnnualGoalSnapshot | undefined;
  onLogChange: (periodKey: string, value: number | null) => void;
}) => {
  const { t } = useTranslation("goals");
  const currentPeriodKey = snapshot?.measurement.currentPeriodKey ?? null;
  const periodKeys =
    goal.cadencePeriod === "month" ? buildMonthKeysForYear(year) : buildWeekPeriodKeysForYear(year);
  const currentIndex = currentPeriodKey ? periodKeys.indexOf(currentPeriodKey) : -1;
  const endIndex = currentIndex >= 0 ? currentIndex : periodKeys.length - 1;
  const startIndex = Math.max(0, endIndex - 7);
  const visiblePeriodKeys = periodKeys.slice(startIndex, endIndex + 1);

  return (
    <div className="goal-card__progress">
      {visiblePeriodKeys.map((periodKey) => {
        const isCurrent = periodKey === currentPeriodKey;
        return (
          <article
            key={periodKey}
            className={`goal-progress-pill${isCurrent ? " goal-progress-pill--active" : ""}`}
          >
            <span>{periodKey.slice(5)}</span>
            <input
              aria-label={`${t("log.periodCount")} ${periodKey}`}
              type="number"
              key={`${goal.id}-${goal.updatedAt}-${periodKey}`}
              defaultValue={goal.progressLog[periodKey] ?? ""}
              onBlur={(event) => {
                const raw = event.target.value.trim();
                onLogChange(periodKey, raw === "" ? null : Number(raw));
              }}
            />
            {isCurrent ? (
              <button
                type="button"
                className="button button--ghost"
                onClick={() => onLogChange(periodKey, (goal.progressLog[periodKey] ?? 0) + 1)}
              >
                {t("log.addOne")}
              </button>
            ) : null}
          </article>
        );
      })}
    </div>
  );
};

const AnnualGoalMilestonesEditor = ({
  goal,
  onAdd,
  onToggle,
  onRemove,
}: {
  goal: AnnualGoal;
  onAdd: (title: string) => void;
  onToggle: (milestoneId: string, completed: boolean) => void;
  onRemove: (milestoneId: string) => void;
}) => {
  const { t } = useTranslation("goals");
  const [titleDraft, setTitleDraft] = useState("");

  return (
    <div className="goal-card__milestones">
      <div className="goal-card__header">
        <strong>{t("milestones.title")}</strong>
        <span>
          {t("milestones.completedCount", {
            completed: goal.milestones.filter((milestone) => milestone.completedAt !== null).length,
            total: goal.milestones.length,
          })}
        </span>
      </div>
      {goal.milestones.length === 0 ? (
        <p className="empty-copy">{t("milestones.empty")}</p>
      ) : (
        <ul className="checklist">
          {goal.milestones.map((milestone) => (
            <li key={milestone.id}>
              <label>
                <input
                  type="checkbox"
                  checked={milestone.completedAt !== null}
                  onChange={(event) => onToggle(milestone.id, event.target.checked)}
                />
                {milestone.title}
              </label>
              <button
                type="button"
                className="button button--ghost"
                onClick={() => onRemove(milestone.id)}
              >
                {t("milestones.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="form-actions">
        <input
          value={titleDraft}
          placeholder={t("milestones.addPlaceholder")}
          aria-label={t("milestones.addPlaceholder")}
          onChange={(event) => setTitleDraft(event.target.value)}
        />
        <button
          type="button"
          className="button"
          onClick={() => {
            const title = titleDraft.trim();
            if (title) {
              onAdd(title);
              setTitleDraft("");
            }
          }}
        >
          {t("milestones.add")}
        </button>
      </div>
    </div>
  );
};

/** The latest trend noted up to the month being looked at. */
const latestTrend = (goal: AnnualGoal, monthKey: string) =>
  Object.values(goal.evaluations)
    .filter((evaluation) => evaluation.monthKey <= monthKey && evaluation.trend)
    .sort((left, right) => right.monthKey.localeCompare(left.monthKey))[0]?.trend ?? null;

/** One line per goal: progress, pace and trend. Everything else is on the goal's own page. */
const AnnualGoalRow = ({
  goal,
  snapshot,
  pace,
  evaluationMonthKey,
}: {
  goal: AnnualGoal;
  snapshot: AnnualGoalSnapshot | undefined;
  pace: GoalPacingItem | undefined;
  evaluationMonthKey: string;
}) => {
  const { t } = useTranslation("goals");
  const { t: tCoach } = useTranslation("coach");
  const trend = latestTrend(goal, evaluationMonthKey);
  const ratio = snapshot?.progressRatio ?? null;

  return (
    <li className="goal-row">
      <Link className="goal-row__title" to={`/objectifs-annuels/${encodeURIComponent(goal.id)}`}>
        {goal.title || t("card.untitled")}
      </Link>
      <span className="goal-card__summary">
        {ratio === null ? null : (
          <span className="goal-bar">
            <span style={{ width: `${Math.min(100, Math.max(0, ratio * 100))}%` }} />
          </span>
        )}
        <span>{formatPercent(ratio, t("format.none"))}</span>
      </span>
      <span className={`goal-pace${pace && !pace.onPace ? " goal-pace--behind" : ""}`}>
        {pace ? (pace.onPace ? tCoach("pacing.onPace") : tCoach("pacing.offPace")) : ""}
      </span>
      <span className="goal-row__trend">
        {annualGoalTrendOptions.find((option) => option.value === trend)?.label ?? ""}
      </span>
    </li>
  );
};

const AnnualGoalCard = ({
  goal,
  snapshot,
  year,
  evaluationMonthKey,
  onSaveGoal,
  onDeleteGoal,
  onSaveEvaluation,
  pace,
  projects,
  linkedProjectId,
  onLinkProject,
}: {
  projects: Project[];
  linkedProjectId: string;
  onLinkProject: (goalId: string, projectId: string) => void;
  pace: GoalPacingItem | undefined;
  goal: AnnualGoal;
  snapshot: AnnualGoalSnapshot | undefined;
  year: number;
  evaluationMonthKey: string;
  onSaveGoal: (goal: AnnualGoal) => Promise<void>;
  onDeleteGoal: (goalId: string) => Promise<void>;
  onSaveEvaluation: (
    goal: AnnualGoal,
    monthKey: string,
    changes: Partial<AnnualGoal["evaluations"][string]>,
  ) => Promise<void>;
}) => {
  const { t } = useTranslation("goals");
  const { t: tCoach } = useTranslation("coach");
  const [draft, setDraft] = useState(goal);

  // `load()` rebuilds every goal after any save, so `goal` is a new object even for goals that did
  // not change. Resetting the draft only on a real change keeps an unsaved edit on this card when
  // another goal is saved.
  const syncedGoalRef = useRef(JSON.stringify(goal));
  useEffect(() => {
    const serialized = JSON.stringify(goal);
    if (serialized === syncedGoalRef.current) {
      return;
    }
    syncedGoalRef.current = serialized;
    setDraft(goal);
  }, [goal]);

  const evaluation = draft.evaluations[evaluationMonthKey] ?? {
    monthKey: evaluationMonthKey,
    score: null,
    trend: null,
    notes: "",
    blockers: "",
  };
  const [scoreDraft, setScoreDraft] = useState(
    evaluation.score === null ? "" : String(evaluation.score),
  );

  useEffect(() => {
    setScoreDraft(evaluation.score === null ? "" : String(evaluation.score));
  }, [evaluation.score]);

  // Builds the next goal off `draft` (not the possibly-stale `goal` prop) so a milestone/log
  // change never discards an unsaved field edit in progress on the same card, then keeps `draft`
  // in sync with what was just persisted.
  const applyGoalPatch = async (updater: (current: AnnualGoal) => AnnualGoal) => {
    const updated = updater(draft);
    setDraft(updated);
    await onSaveGoal(updated);
  };

  return (
    <article className="goal-card">
      <div className="goal-card__header">
        <div>
          <strong>{goal.title || t("card.untitled")}</strong>
          <p className="empty-copy">{snapshot?.sourceLabel ?? t("card.sourceManualFallback")}</p>
        </div>
        <div className="task-card__quick-actions">
          <button className="button" type="button" onClick={() => void onSaveGoal(draft)}>
            {t("card.save")}
          </button>
          <button
            className="button button--ghost"
            type="button"
            onClick={() => void onDeleteGoal(goal.id)}
          >
            {t("card.delete")}
          </button>
        </div>
      </div>

      {pace ? (
        <p className={`goal-pace${pace.onPace ? "" : " goal-pace--behind"}`}>
          <strong>{pace.onPace ? tCoach("pacing.onPace") : tCoach("pacing.offPace")}</strong>
          {pace.gap ? ` · ${pace.gap}` : ""}
        </p>
      ) : null}

      {/* Settings, logs and the monthly evaluation are three separate moments. */}
      {snapshot?.progressRatio != null ? (
        <div className="goal-card__summary">
          <div className="goal-bar">
            <span
              style={{ width: `${Math.min(100, Math.max(0, snapshot.progressRatio * 100))}%` }}
            />
          </div>
          <span>{formatPercent(snapshot.progressRatio, t("format.none"))}</span>
        </div>
      ) : null}

      <details className="goal-details" open>
        <summary>{t("card.moments.track")}</summary>
        <AnnualGoalMeasurementReadout goal={goal} snapshot={snapshot} />

        <div className="goal-card__tags">
          {snapshot?.linkedWeeklyMetricLabels.map((label) => (
            <span key={`weekly-${label}`} className="tag-chip">
              {label}
            </span>
          ))}
          {snapshot?.linkedDailyHabitLabels.map((label) => (
            <span key={`daily-${label}`} className="tag-chip">
              {label}
            </span>
          ))}
        </div>

        {goal.measurementType === "numeric" ? (
          <div className="goal-card__progress">
            {(snapshot?.monthlyProgress ?? []).map((point) => (
              <article
                key={point.monthKey}
                className={`goal-progress-pill${point.monthKey === evaluationMonthKey ? " goal-progress-pill--active" : ""}`}
              >
                <span>{point.monthKey.slice(5)}</span>
                <strong>{point.value === null ? t("format.none") : Math.round(point.value)}</strong>
              </article>
            ))}
          </div>
        ) : null}

        {draft.measurementType === "cumulative" ? (
          <CumulativeLogEditor
            goal={draft}
            year={year}
            snapshot={snapshot}
            onLogChange={(periodKey, value) =>
              void applyGoalPatch((current) =>
                setAnnualGoalProgressLogEntry(current, periodKey, value),
              )
            }
          />
        ) : null}

        {draft.measurementType === "recurring" ? (
          <RecurringLogEditor
            goal={draft}
            year={year}
            snapshot={snapshot}
            onLogChange={(periodKey, value) =>
              void applyGoalPatch((current) =>
                setAnnualGoalProgressLogEntry(current, periodKey, value),
              )
            }
          />
        ) : null}

        <AnnualGoalMilestonesEditor
          goal={draft}
          onAdd={(title) =>
            void applyGoalPatch((current) => addAnnualGoalMilestone(current, title))
          }
          onToggle={(milestoneId, completed) =>
            void applyGoalPatch((current) =>
              updateAnnualGoalMilestone(current, milestoneId, {
                completedAt: completed ? getTodayDate() : null,
              }),
            )
          }
          onRemove={(milestoneId) =>
            void applyGoalPatch((current) => removeAnnualGoalMilestone(current, milestoneId))
          }
        />
      </details>
      <details className="goal-details">
        <summary>{t("card.moments.evaluate", { monthKey: evaluationMonthKey })}</summary>
        <div className="goal-card__evaluation">
          <div className="task-card__grid">
            <label className="stacked-field">
              <span>{t("card.scoreLabel", { monthKey: evaluationMonthKey })}</span>
              <input
                type="number"
                value={scoreDraft}
                onChange={(event) => setScoreDraft(event.target.value)}
                onBlur={() =>
                  void onSaveEvaluation(goal, evaluationMonthKey, {
                    score: scoreDraft.trim() === "" ? null : Number(scoreDraft),
                  })
                }
              />
            </label>
            <label className="stacked-field">
              <span>{t("card.trend")}</span>
              <select
                value={evaluation.trend ?? ""}
                onChange={(event) =>
                  void onSaveEvaluation(goal, evaluationMonthKey, {
                    trend: event.target.value
                      ? (event.target.value as NonNullable<typeof evaluation.trend>)
                      : null,
                  })
                }
              >
                <option value="">{t("card.trendNone")}</option>
                {annualGoalTrendOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="note-field">
            <span className="note-field__label">{t("card.notes")}</span>
            <PersistedTextarea
              key={`${goal.id}-${evaluationMonthKey}-notes`}
              rows={5}
              savedValue={evaluation.notes}
              onPersist={(value) =>
                void onSaveEvaluation(goal, evaluationMonthKey, { notes: value })
              }
            />
          </label>
          <label className="note-field">
            <span className="note-field__label">{t("card.blockers")}</span>
            <PersistedTextarea
              key={`${goal.id}-${evaluationMonthKey}-blockers`}
              rows={5}
              savedValue={evaluation.blockers}
              onPersist={(value) =>
                void onSaveEvaluation(goal, evaluationMonthKey, { blockers: value })
              }
            />
          </label>
        </div>
      </details>
      <details className="goal-details">
        <summary>{t("card.moments.define")}</summary>
        <label className="stacked-field">
          <span>{t("card.project")}</span>
          <select
            value={linkedProjectId}
            onChange={(event) => onLinkProject(goal.id, event.target.value)}
          >
            <option value="">{t("card.projectNone")}</option>
            {projects
              .filter((project) => project.status === "active" || project.id === linkedProjectId)
              .map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
          </select>
        </label>
        <AnnualGoalFields
          goal={draft}
          onChange={setDraft}
          descriptionField={
            <label className="note-field">
              <span className="note-field__label">{t("card.fields.description")}</span>
              <PersistedTextarea
                key={`${goal.id}-description`}
                rows={5}
                debounceMs={0}
                savedValue={draft.description}
                onPersist={(value) => setDraft((current) => ({ ...current, description: value }))}
              />
            </label>
          }
        />
      </details>
    </article>
  );
};

export const AnnualGoalsPage = () => {
  const { t } = useTranslation("goals");
  const { t: tCommon } = useTranslation("common");
  const toast = useToast();
  const { repository, settings, updateSettings, healthRevision } = useAppContext();
  const { hold, forRequest, forLoad, reloadKey } = useRequestSettings(settings);
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    void repository.listProjects().then(setProjects);
  }, [repository]);
  const linkProject = (goalId: string, projectId: string) => {
    void updateSettings((current) => {
      const { [goalId]: _previous, ...others } = current.goalProjectLinks;
      return {
        ...current,
        goalProjectLinks: projectId ? { ...others, [goalId]: projectId } : others,
      };
    });
  };
  const pacingService = useMemo(() => new GoalPacingService(new GatewayAiProvider()), []);
  const currentYear = Number(getTodayDate().slice(0, 4));
  const [selectedYear, setSelectedYear] = useSessionState("goals.year", currentYear);
  const [evaluationMonthKey, setEvaluationMonthKey] = useSessionState(
    "goals.month",
    getMonthKey(getTodayDate()),
  );
  const [goals, setGoals] = useState<AnnualGoal[]>([]);
  const [snapshots, setSnapshots] = useState<AnnualGoalSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAllStatuses, setShowAllStatuses] = useSessionState("goals.showAll", false);
  const { goalId } = useParams();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [pacingResult, setPacingResult] = useState<GoalPacingResult | null>(null);
  const [pacingLoading, setPacingLoading] = useState(false);
  const pacingRequest = useLatestRequest();
  const hasValidSelectedYear = useMemo(
    () => Number.isInteger(selectedYear) && selectedYear >= 2000 && selectedYear <= 2100,
    [selectedYear],
  );
  const hasValidEvaluationMonth = useMemo(
    () => /^\d{4}-\d{2}$/.test(evaluationMonthKey),
    [evaluationMonthKey],
  );
  const [draftGoal, setDraftGoal] = useState<AnnualGoal>(
    createEmptyAnnualGoal({
      dimension: "global",
    }),
  );

  const hasLoadedOnceRef = useRef(false);

  const loadRequest = useLatestRequest();
  const newestLoadRef = useRef<Promise<void> | null>(null);

  const load = useCallback((): Promise<void> => {
    const own: Promise<void> = loadRequest.run(async (signal) => {
      if (!hasLoadedOnceRef.current) {
        setLoading(true);
      }
      const [nextGoals, nextSnapshots] = await Promise.all([
        repository.listAnnualGoals(),
        repository.computeAnnualGoalSnapshots(selectedYear),
      ]);
      if (!signal.isLatest()) {
        // A caller that saved something waits for the load that replaced this one to show it.
        if (newestLoadRef.current !== own) await newestLoadRef.current;
        return;
      }
      setGoals(nextGoals);
      setSnapshots(nextSnapshots);
      hasLoadedOnceRef.current = true;
      setLoading(false);
    });
    newestLoadRef.current = own;
    return own;
  }, [loadRequest, repository, selectedYear]);

  // A snapshot can follow health data (the weight), which a sync may bring after the page opened.
  useEffect(() => {
    void load();
    return loadRequest.invalidate;
  }, [healthRevision, load, loadRequest]);

  const runPacing = useCallback(
    async (options: {
      year: number;
      trigger: "auto" | "explicit";
      bypassCache?: boolean;
      provider?: AiProviderId;
      /** Taken by the automatic load before its own wait. */
      current?: () => AppSettings;
    }) => {
      const current = options.current ?? forRequest();
      await pacingRequest.run(async (signal) => {
        setPacingLoading(true);
        if (options.trigger !== "auto") {
          setPacingResult(null);
        }
        try {
          const snapshotInputs = await resolveGoalPacingSnapshotInputs(repository, options.year, {
            asOfDate: getTodayDate(),
            evaluationMonthKey,
          });
          const result = await pacingService.buildPacing(repository, {
            year: options.year,
            settings: withAiProvider(current(), options.provider),
            snapshotInputs,
            trigger: options.trigger,
            bypassCache: options.bypassCache,
          });
          if (!signal.isLatest()) {
            return;
          }
          setPacingResult(result);
        } finally {
          if (signal.isLatest()) {
            setPacingLoading(false);
          }
        }
      });
    },
    [evaluationMonthKey, forRequest, pacingRequest, pacingService, repository, reloadKey],
  );

  useEffect(() => {
    hold();
    setPacingResult(null);
  }, [hold, selectedYear]);

  useEffect(() => {
    if (loading || !hasValidSelectedYear || !hasValidEvaluationMonth) {
      return;
    }

    const current = forLoad();
    void (async () => {
      const stored = await loadLatestGoalPacing(repository, pacingService, selectedYear);
      if (stored && stored.message.scopeKey === String(selectedYear)) {
        // A stored result stays as-is until the user regenerates; no hash re-check.
        setPacingResult(stored);
        return;
      }
      await runPacing({ year: selectedYear, trigger: "auto", current });
    })();
  }, [
    forLoad,
    hasValidEvaluationMonth,
    hasValidSelectedYear,
    loading,
    pacingService,
    repository,
    runPacing,
    selectedYear,
  ]);

  const snapshotMap = useMemo(
    () => new Map(snapshots.map((snapshot) => [snapshot.goal.id, snapshot])),
    [snapshots],
  );

  const goalTitlesById = useMemo(
    () => new Map(goals.map((goal) => [goal.id, goal.title])),
    [goals],
  );

  const pacingByGoalId = useMemo(
    () =>
      new Map(
        (pacingResult?.message.scopeKey === String(selectedYear)
          ? pacingResult.pacing.goals
          : []
        ).map((item) => [item.goalId, item]),
      ),
    [pacingResult, selectedYear],
  );

  const deleting = useHiddenIds();
  const visibleGoals = useMemo(
    () =>
      (showAllStatuses ? goals : goals.filter((goal) => goal.status === "active")).filter(
        (goal) => !deleting.isHidden(goal.id),
      ),
    [deleting, goals, showAllStatuses],
  );

  const saveGoal = useCallback(
    async (goal: AnnualGoal) => {
      await repository.saveAnnualGoal(goal);
      await load();
    },
    [load, repository],
  );

  const deleteGoal = useCallback(
    async (goalId: string) => {
      const title = goals.find((goal) => goal.id === goalId)?.title ?? "";
      deleting.hide(goalId);
      toast.undoable({
        message: tCommon("undo.goalDeleted", { title: title || t("card.untitled") }),
        commit: async () => {
          await repository.deleteAnnualGoal(goalId);
          await load();
          deleting.show(goalId);
        },
        restore: () => deleting.show(goalId),
      });
    },
    [deleting, goals, load, repository, t, tCommon, toast],
  );

  const saveEvaluation = useCallback(
    async (
      goal: AnnualGoal,
      monthKey: string,
      changes: Partial<AnnualGoal["evaluations"][string]>,
    ) => {
      await repository.saveAnnualGoal(updateAnnualGoalEvaluation(goal, monthKey, changes));
      await load();
    },
    [load, repository],
  );

  if (loading) {
    return <PageLoading label={t("loading")} />;
  }

  const pilot = (
    <SectionCard title={t("pilot.title")} subtitle={t("pilot.subtitle")}>
      <div className="task-card__grid">
        <label className="stacked-field">
          <span>{t("pilot.year")}</span>
          <input
            type="number"
            value={selectedYear}
            onChange={(event) => setSelectedYear(Number(event.target.value || currentYear))}
          />
        </label>
        <MonthInput
          label={t("pilot.month")}
          value={evaluationMonthKey}
          onChange={setEvaluationMonthKey}
        />
      </div>
    </SectionCard>
  );

  if (goalId) {
    const goal = goals.find((candidate) => candidate.id === goalId);
    // Gone, or just deleted: the list is where the undo makes sense.
    if (!goal || deleting.isHidden(goal.id)) {
      return <Navigate to="/objectifs-annuels" replace />;
    }
    return (
      <div className="page">
        <PageHeader
          eyebrow={t("hero.eyebrow")}
          title={goal.title || t("card.untitled")}
          copy={t("detail.copy")}
        />
        <Link className="button goal-back" to="/objectifs-annuels">
          {t("detail.back")}
        </Link>
        {pilot}
        <AnnualGoalCard
          key={goal.id}
          goal={goal}
          snapshot={snapshotMap.get(goal.id)}
          year={selectedYear}
          evaluationMonthKey={evaluationMonthKey}
          onSaveGoal={saveGoal}
          onDeleteGoal={deleteGoal}
          onSaveEvaluation={saveEvaluation}
          pace={pacingByGoalId.get(goal.id)}
          projects={projects}
          linkedProjectId={settings.goalProjectLinks[goal.id] ?? ""}
          onLinkProject={linkProject}
        />
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader eyebrow={t("hero.eyebrow")} title={t("hero.title")} copy={t("hero.copy")} />

      {pilot}

      {/* The empty form used to sit above the goals; open it on request once there are some. */}
      {goals.length > 0 && !creating ? (
        <div className="form-actions">
          <button className="button" type="button" onClick={() => setCreating(true)}>
            {t("create.open")}
          </button>
        </div>
      ) : (
        <SectionCard title={t("create.title")} subtitle={t("create.subtitle")}>
          <div className="note-stack">
            <AnnualGoalFields
              goal={draftGoal}
              onChange={setDraftGoal}
              descriptionField={
                <label className="note-field">
                  <span className="note-field__label">{t("card.fields.description")}</span>
                  <PersistedTextarea
                    key="new-goal-description"
                    rows={5}
                    debounceMs={0}
                    savedValue={draftGoal.description}
                    onPersist={(value) =>
                      setDraftGoal((current) => ({ ...current, description: value }))
                    }
                  />
                </label>
              }
            />
          </div>
          <div className="form-actions">
            <button
              className="button button--primary"
              type="button"
              onClick={async () => {
                const saved = await repository.saveAnnualGoal(draftGoal);
                setDraftGoal(createEmptyAnnualGoal({ dimension: "global" }));
                setCreating(false);
                await load();
                // The new goal opens on its own page, where the rest is filled in.
                navigate(`/objectifs-annuels/${encodeURIComponent(saved.id)}`);
              }}
            >
              {t("create.button")}
            </button>
            {goals.length > 0 ? (
              <button
                className="button button--ghost"
                type="button"
                onClick={() => setCreating(false)}
              >
                {tCommon("actions.cancel")}
              </button>
            ) : null}
          </div>
        </SectionCard>
      )}

      <SectionCard title={t("list.title")} subtitle={t("list.subtitle")}>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={showAllStatuses}
            onChange={(event) => setShowAllStatuses(event.target.checked)}
          />
          {t("list.showAll")}
        </label>
        {visibleGoals.length === 0 ? (
          <p className="empty-copy">{t("list.empty")}</p>
        ) : (
          <ul className="goal-list goal-rows">
            {visibleGoals.map((goal) => (
              <AnnualGoalRow
                key={goal.id}
                goal={goal}
                snapshot={snapshotMap.get(goal.id)}
                pace={pacingByGoalId.get(goal.id)}
                evaluationMonthKey={evaluationMonthKey}
              />
            ))}
          </ul>
        )}
      </SectionCard>

      {/* The goals come first; the coach's full reading sits under them. */}
      <SectionCard title={t("pacing.title")} subtitle={t("pacing.subtitle")}>
        <GoalPacingPanel
          result={pacingResult?.message.scopeKey === String(selectedYear) ? pacingResult : null}
          loading={pacingLoading}
          settings={settings}
          goalTitlesById={goalTitlesById}
          onRequestCoach={() => void runPacing({ year: selectedYear, trigger: "explicit" })}
          onRetryWith={(provider) =>
            void runPacing({
              year: selectedYear,
              trigger: "explicit",
              bypassCache: true,
              provider,
            })
          }
          onRegenerate={() =>
            void runPacing({ year: selectedYear, trigger: "explicit", bypassCache: true })
          }
        />
      </SectionCard>
    </div>
  );
};
