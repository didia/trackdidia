import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import {
  DEFAULT_MILESTONE_COUNT,
  isAtMilestone,
  listWeightMilestones,
  MAX_MILESTONE_COUNT,
  MILESTONE_CONFIRM_DAYS,
  MIN_MILESTONE_STEP_KG,
  parseRewards,
  saveWeightMilestones,
  validateWeightMilestones,
  type WeightMilestonePlan,
} from "../domain/weight-milestones";
import type { WeightTrendPoint } from "../domain/weight-trend";
import { formatDateMedium } from "../lib/date";
import { formatExactWeight, formatWeight } from "../lib/format";
import { SectionCard } from "./SectionCard";
import { WeightRewardsList } from "./WeightRewardsList";

/** The weight objective in milestones, and the reward of each. Rules: `domain/weight-milestones.ts`. */
export const WeightMilestonesCard = ({ latest }: { latest: WeightTrendPoint }) => {
  const { t } = useTranslation("weight");
  const { settings } = useAppContext();
  const [editing, setEditing] = useState(false);
  const plan = settings.weightMilestones;

  return (
    <SectionCard
      title={t("milestones.title")}
      subtitle={plan ? undefined : t("milestones.intro")}
      aside={
        plan && !editing ? (
          <button type="button" className="button" onClick={() => setEditing(true)}>
            {t("milestones.edit")}
          </button>
        ) : undefined
      }
    >
      {editing ? (
        <MilestonesForm plan={plan} trendKg={latest.trendKg} onClose={() => setEditing(false)} />
      ) : plan ? (
        <MilestonesProgress plan={plan} trendKg={latest.trendKg} />
      ) : (
        <button type="button" className="button button--primary" onClick={() => setEditing(true)}>
          {t("milestones.set")}
        </button>
      )}
    </SectionCard>
  );
};

const MilestonesProgress = ({ plan, trendKg }: { plan: WeightMilestonePlan; trendKg: number }) => {
  const { t } = useTranslation("weight");
  const milestones = listWeightMilestones(plan);
  const reached = milestones.filter((milestone) => milestone.reached).length;
  const next = milestones.find((milestone) => !milestone.reached);
  const confirming = next !== undefined && isAtMilestone(trendKg, next.weightKg);

  const statusOf = (weightKg: number, isReached: boolean): string => {
    const won = plan.unlocked.find((entry) => entry.weightKg === weightKg);
    if (won?.claimedOn)
      return t("milestones.status.claimed", { date: formatDateMedium(won.claimedOn) });
    if (won) return t("milestones.status.unlocked", { date: formatDateMedium(won.reachedOn) });
    return t(isReached ? "milestones.status.reached" : "milestones.status.open");
  };

  return (
    <>
      <WeightRewardsList />
      <div className="weight-milestones__steps" aria-hidden="true">
        {milestones.map((milestone) => (
          <i key={milestone.number} data-reached={milestone.reached} />
        ))}
      </div>
      <dl className="weight-summary">
        {next ? (
          <>
            <div>
              <dt>{t("milestones.next")}</dt>
              <dd>
                <strong>{formatExactWeight(next.weightKg)}</strong>
                {confirming ? null : (
                  <span>
                    {t("milestones.remaining", { value: formatWeight(trendKg - next.weightKg) })}
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t("milestones.reward")}</dt>
              <dd>
                <strong>{next.reward}</strong>
              </dd>
            </div>
          </>
        ) : null}
        <div>
          <dt>{t("milestones.progressLabel")}</dt>
          <dd>
            <strong>{t("milestones.progress", { reached, count: plan.count })}</strong>
          </dd>
        </div>
      </dl>
      {confirming ? (
        <p role="status">{t("milestones.confirming", { count: MILESTONE_CONFIRM_DAYS })}</p>
      ) : null}
      {next ? null : <p>{t("milestones.done")}</p>}
      <details className="weight-milestones__list">
        <summary>{t("milestones.show")}</summary>
        <table className="weight-table">
          <caption className="visually-hidden">{t("milestones.caption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("milestones.columns.weight")}</th>
              <th scope="col">{t("milestones.columns.reward")}</th>
              <th scope="col">{t("milestones.columns.status")}</th>
            </tr>
          </thead>
          <tbody>
            {milestones.map((milestone) => (
              <tr key={milestone.number}>
                <th scope="row">{formatExactWeight(milestone.weightKg)}</th>
                <td>{milestone.reward}</td>
                <td>{statusOf(milestone.weightKg, milestone.reached)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
};

/** Accepts "99,5" as well as "99.5". */
const toNumber = (text: string): number =>
  text.trim() === "" ? Number.NaN : Number(text.trim().replace(",", "."));

const MilestonesForm = ({
  plan,
  trendKg,
  onClose,
}: {
  plan: WeightMilestonePlan | null;
  trendKg: number;
  onClose: () => void;
}) => {
  const { t } = useTranslation("weight");
  const { updateSettings, calendarDay } = useAppContext();
  const [start, setStart] = useState(() =>
    (plan ? plan.startKg : Math.round(trendKg * 10) / 10).toLocaleString("fr-CA"),
  );
  const [target, setTarget] = useState(() => plan?.targetKg.toLocaleString("fr-CA") ?? "");
  const [count, setCount] = useState(() => String(plan?.count ?? DEFAULT_MILESTONE_COUNT));
  const [rewards, setRewards] = useState(() => plan?.rewards.join("\n") ?? "");
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState(false);

  const draft = {
    startKg: toNumber(start),
    targetKg: toNumber(target),
    count: toNumber(count),
    rewards: parseRewards(rewards),
  };
  const error = validateWeightMilestones(draft);
  const stepKnown = error === null || error === "rewards";

  const write = async (
    next: (stored: WeightMilestonePlan | null) => WeightMilestonePlan | null,
  ) => {
    setSaving(true);
    setFailed(false);
    try {
      await updateSettings((current) => ({
        ...current,
        weightMilestones: next(current.weightMilestones),
      }));
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!error) void write((stored) => saveWeightMilestones(stored, draft, calendarDay));
  };

  return (
    <form className="weight-milestones__form" onSubmit={submit} noValidate>
      <div className="form-section__grid">
        <label className="stacked-field">
          <span>{t("milestones.form.start")}</span>
          <input
            inputMode="decimal"
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        </label>
        <label className="stacked-field">
          <span>{t("milestones.form.target")}</span>
          <input
            inputMode="decimal"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
        </label>
        <label className="stacked-field">
          <span>{t("milestones.form.count")}</span>
          <input
            inputMode="numeric"
            value={count}
            onChange={(event) => setCount(event.target.value)}
          />
        </label>
      </div>
      {stepKnown ? (
        <p className="field-card__helper">
          {t("milestones.form.step", {
            value: formatExactWeight((draft.startKg - draft.targetKg) / draft.count),
          })}
        </p>
      ) : null}
      <label className="stacked-field">
        <span>{t("milestones.form.rewards")}</span>
        <textarea
          rows={6}
          placeholder={t("milestones.form.rewardsPlaceholder")}
          value={rewards}
          onChange={(event) => setRewards(event.target.value)}
        />
      </label>
      <p className="field-card__helper">{t("milestones.form.rewardsHint")}</p>
      {plan?.unlocked.length ? (
        <p className="field-card__helper">{t("milestones.form.keeps")}</p>
      ) : null}
      {submitted && error ? (
        <p className="field-error" role="alert">
          {t(`milestones.errors.${error}`, {
            max: MAX_MILESTONE_COUNT,
            value: formatExactWeight(MIN_MILESTONE_STEP_KG),
          })}
        </p>
      ) : null}
      {failed ? (
        <p className="field-error" role="alert">
          {t("milestones.form.failed")}
        </p>
      ) : null}
      {removing ? <p role="alert">{t("milestones.form.removeAsk")}</p> : null}
      <div className="section-actions">
        {removing ? (
          <>
            <button
              type="button"
              className="button"
              disabled={saving}
              onClick={() => void write(() => null)}
            >
              {t("milestones.form.removeConfirm")}
            </button>
            <button type="button" className="button" onClick={() => setRemoving(false)}>
              {t("milestones.form.cancel")}
            </button>
          </>
        ) : (
          <>
            <button type="submit" className="button button--primary" disabled={saving}>
              {t("milestones.form.save")}
            </button>
            <button type="button" className="button" onClick={onClose}>
              {t("milestones.form.cancel")}
            </button>
            {plan ? (
              <button
                type="button"
                className="button button--ghost"
                onClick={() => setRemoving(true)}
              >
                {t("milestones.form.remove")}
              </button>
            ) : null}
          </>
        )}
      </div>
    </form>
  );
};
