import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import {
  buildCommitmentPeriod,
  consecutiveMisses,
  isNotApplicable,
  nextOpportunity,
  tally,
  yearPlanFor,
} from "../../domain/commitments";
import { updatePrinciple, updatePrincipleDetail } from "../../domain/daily-entry";
import { prioritiesFor } from "../../domain/priorities";
import type { Commitment, DailyEntry, PrincipleAnswer, PrincipleKey } from "../../domain/types";
import { t as translate } from "../../i18n";
import { addDays, toLocalTimeInputValue } from "../../lib/date";
import { TREND_DAYS, useRecentDays } from "../RecentTrend";
import { SectionCard } from "../SectionCard";
import { Figures } from "./Figures";
import { MissionAndRules } from "./MissionAndRules";

type Save = (update: (current: DailyEntry) => DailyEntry) => Promise<unknown>;

const principleLabel = (key: PrincipleKey) => translate(`${key}.label`, { ns: "principles" });

const AnswerButtons = ({
  label,
  value,
  onAnswer,
}: {
  label: string;
  value: PrincipleAnswer;
  onAnswer: (value: PrincipleAnswer) => void;
}) => {
  const { t } = useTranslation("commitments");
  const options = [
    { answer: true, text: t("answer.yes"), look: "" },
    { answer: false, text: t("answer.no"), look: " toggle--muted" },
    { answer: "not_applicable", text: t("answer.notApplicable"), look: " toggle--ghost" },
  ] as const;
  return (
    <div className="toggle-group" role="group" aria-label={label}>
      {options.map(({ answer, text, look }) => (
        <button
          key={text}
          type="button"
          aria-pressed={value === answer}
          className={`toggle${look}${value === answer ? " toggle--active" : ""}`}
          // A second tap takes the answer back.
          onClick={() => onAnswer(value === answer ? null : answer)}
        >
          {text}
        </button>
      ))}
    </div>
  );
};

/** What to do about a miss: when to start again, and, only if you say so, what got in the way. */
const AfterMiss = ({
  commitment,
  entry,
  misses,
  tags,
  save,
}: {
  commitment: Commitment;
  entry: DailyEntry;
  misses: number;
  tags: string[];
  save: Save;
}) => {
  const { t } = useTranslation("commitments");
  // Noted once for the commitment, beside the first principle that was missed.
  const key = commitment.keys.find((candidate) => entry.principleChecks[candidate] === false);
  if (!key) return null;
  const detail = entry.principleDetails?.[key];
  const chosen = detail?.friction ?? [];
  const setTags = (friction: string[]) =>
    void save((current) => updatePrincipleDetail(current, key, { friction }));
  return (
    <div className="commitment-after">
      {misses >= 2 ? <p>{t("day.twice", { n: misses })}</p> : null}
      <label className="stacked-field">
        <span>{t("day.resume")}</span>
        <input
          type="text"
          aria-label={t("day.resumeFor", { name: commitment.label })}
          defaultValue={detail?.resume ?? ""}
          onBlur={(event) => {
            const resume = event.target.value.trim();
            if (resume !== (detail?.resume ?? "")) {
              void save((current) => updatePrincipleDetail(current, key, { resume }));
            }
          }}
        />
      </label>
      <details>
        <summary>{t("day.friction")}</summary>
        <div className="tag-row">
          {[...new Set([...tags, ...chosen])].map((tag) => (
            <button
              key={tag}
              type="button"
              aria-pressed={chosen.includes(tag)}
              className={`tag-chip${chosen.includes(tag) ? " tag-chip--active" : ""}`}
              onClick={() =>
                setTags(
                  chosen.includes(tag) ? chosen.filter((other) => other !== tag) : [...chosen, tag],
                )
              }
            >
              {tag}
            </button>
          ))}
          <input
            type="text"
            aria-label={t("day.addFriction")}
            placeholder={t("day.addFriction")}
            onKeyDown={(event) => {
              const tag = event.currentTarget.value.trim();
              if (event.key !== "Enter" || !tag) return;
              event.preventDefault();
              event.currentTarget.value = "";
              if (!chosen.includes(tag)) setTags([...chosen, tag]);
            }}
          />
        </div>
      </details>
    </div>
  );
};

/** What I promised today, what matters most, and where to start again. */
export const CommitmentsCard = ({ entry, save }: { entry: DailyEntry; save: Save }) => {
  const { t } = useTranslation("commitments");
  const { settings, pomodoro } = useAppContext();
  const recent = useRecentDays(entry);
  const plan = yearPlanFor(settings.yearPlans, entry.date);
  if (!plan || plan.commitments.length === 0) return null;

  const dates = Array.from({ length: TREND_DAYS }, (_, index) =>
    addDays(entry.date, index + 1 - TREND_DAYS),
  );
  const { rows } = buildCommitmentPeriod(
    settings.yearPlans,
    recent.filter((day): day is DailyEntry => day !== null),
    dates,
    { date: entry.date, time: toLocalTimeInputValue(new Date().toISOString()) },
  );
  const today = rows.flatMap(({ commitment, days }) => {
    const last = days[days.length - 1];
    return last?.date === entry.date ? [{ commitment, days, status: last.status }] : [];
  });
  const next = nextOpportunity(today);
  const yesterday = recent[recent.length - 2];

  const priorityIds = prioritiesFor(settings, entry.date);
  const open = priorityIds.flatMap((id) => pomodoro.taskOptions.filter((task) => task.id === id));
  const intention = entry.morningIntention.trim().split("\n")[0];
  const main = open[0]?.title ?? (priorityIds.length === 0 ? intention : "");

  const answer = (commitment: Commitment, keys: PrincipleKey[], value: PrincipleAnswer) =>
    void save((current) => {
      let changed = keys.reduce((day, key) => updatePrinciple(day, key, value), current);
      for (const key of value === true ? commitment.implies : []) {
        if (changed.principleChecks[key] == null) changed = updatePrinciple(changed, key, true);
      }
      return changed;
    });
  const answerOf = (key: PrincipleKey): PrincipleAnswer =>
    isNotApplicable(entry, key) ? "not_applicable" : (entry.principleChecks[key] ?? null);

  return (
    <SectionCard title={t("day.title")}>
      <p className="commitment-priority">
        {main ? (
          <>
            {t("day.priority")} <strong>{main}</strong>
          </>
        ) : (
          t(priorityIds.length > 0 ? "day.allPrioritiesDone" : "day.noPriority")
        )}
        {open.length > 1 ? (
          <small>
            {t("day.prioritySecondary", {
              titles: open
                .slice(1)
                .map(({ title }) => title)
                .join(", "),
            })}
          </small>
        ) : null}
      </p>

      {next ? (
        <p className="commitment-next">
          {t(next.day === "today" ? "day.nextToday" : "day.nextTomorrow", {
            label: next.commitment.label,
            when: next.commitment.when,
          })}
        </p>
      ) : null}

      {plan.commitments.flatMap(({ id, label, keys }) =>
        keys.flatMap((key) => {
          const resume = yesterday?.principleDetails?.[key]?.resume;
          return resume && yesterday?.principleChecks[key] === false
            ? [
                <p key={`${id}-${key}`} className="commitment-next">
                  {t("day.yesterdayResume", { label, resume })}
                </p>,
              ]
            : [];
        }),
      )}

      <ul className="commitment-list">
        {today.map(({ commitment, days, status }) => {
          const skipped = commitment.keys.filter((key) => isNotApplicable(entry, key));
          const single = commitment.keys.length === 1;
          // A prayer said later still counts as a prayer: asked only once the commitment is missed.
          const later = status === "missed" ? commitment.implies : [];
          const asked = [...(single ? [] : commitment.keys), ...later];
          return (
            <li key={commitment.id} data-status={status}>
              <div className="commitment-row">
                <div>
                  <h3>{commitment.label}</h3>
                  <p title={commitment.what}>{commitment.when}</p>
                </div>
                {single ? (
                  <AnswerButtons
                    label={commitment.label}
                    value={answerOf(commitment.keys[0])}
                    onAnswer={(value) => answer(commitment, commitment.keys, value)}
                  />
                ) : (
                  <span className="muted-copy">{t(`status.${status}`)}</span>
                )}
              </div>
              {asked.map((key) => (
                <div key={key} className="commitment-row commitment-row--part">
                  <span>{principleLabel(key)}</span>
                  <AnswerButtons
                    label={principleLabel(key)}
                    value={answerOf(key)}
                    onAnswer={(value) => answer(commitment, [key], value)}
                  />
                </div>
              ))}
              {skipped.map((key) => (
                <label key={`why-${key}`} className="stacked-field">
                  <span>{t("answer.reason")}</span>
                  <input
                    type="text"
                    aria-label={t("answer.reasonFor", {
                      name: single ? commitment.label : principleLabel(key),
                    })}
                    defaultValue={entry.principleDetails?.[key]?.reason ?? ""}
                    onBlur={(event) => {
                      const reason = event.target.value.trim();
                      if (reason !== (entry.principleDetails?.[key]?.reason ?? "")) {
                        void save((current) => updatePrincipleDetail(current, key, { reason }));
                      }
                    }}
                  />
                </label>
              ))}
              {status === "missed" ? (
                <AfterMiss
                  commitment={commitment}
                  entry={entry}
                  misses={consecutiveMisses(days)}
                  tags={plan.frictionTags}
                  save={save}
                />
              ) : null}
            </li>
          );
        })}
      </ul>

      <Figures tally={tally(today.map(({ status }) => status))} />
      <MissionAndRules plan={plan} />
    </SectionCard>
  );
};
