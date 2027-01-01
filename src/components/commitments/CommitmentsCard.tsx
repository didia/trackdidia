import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useGtdExternalChangeRevision } from "../../app/gtd-external-change";
import { useAsyncResource } from "../../app/use-latest-request";
import {
  buildCommitmentPeriod,
  commitmentStatus,
  consecutiveMisses,
  isNotApplicable,
  nextOpportunity,
  tally,
  yearPlanFor,
} from "../../domain/commitments";
import { implyPrinciple, updatePrinciple, updatePrincipleDetail } from "../../domain/daily-entry";
import { prioritiesFor } from "../../domain/priorities";
import type { Commitment, DailyEntry, PrincipleAnswer, PrincipleKey } from "../../domain/types";
import { t as translate } from "../../i18n";
import { addDays, toLocalTimeInputValue } from "../../lib/date";
import { TREND_DAYS, useRecentDays } from "../RecentTrend";
import { SectionCard } from "../SectionCard";
import { CommitInput } from "./CommitInput";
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
        <CommitInput
          type="text"
          aria-label={t("day.resumeFor", { name: commitment.label })}
          value={detail?.resume ?? ""}
          onCommit={(resume) =>
            void save((current) => updatePrincipleDetail(current, key, { resume }))
          }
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
  const { repository, settings } = useAppContext();
  const recent = useRecentDays(entry);
  const plan = yearPlanFor(settings.yearPlans, entry.date);
  const priorityIds = prioritiesFor(settings, entry.date);
  const revision = useGtdExternalChangeRevision();
  const { data: priorities } = useAsyncResource(
    `${priorityIds.join("|")}#${revision}`,
    async () => {
      if (priorityIds.length === 0) return [];
      const tasks = await repository.listTasks({ includeCompleted: true });
      return priorityIds.flatMap((id) => tasks.filter((task) => task.id === id));
    },
    { refreshing: true },
  );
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

  // Any open task can be picked, scheduled ones included: asked of the tasks, not of the timer.
  const open = (priorities ?? []).filter((task) => task.status === "active");
  const allDone =
    open.length === 0 && (priorities ?? []).some((task) => task.status === "completed");
  const intention = entry.morningIntention.trim().split("\n")[0];
  const main = open[0]?.title ?? (priorityIds.length === 0 ? intention : "");

  const answer = (commitment: Commitment, keys: PrincipleKey[], value: PrincipleAnswer) =>
    void save((current) => {
      const changed = keys.reduce((day, key) => updatePrinciple(day, key, value), current);
      // Only keeping the commitment itself implies the others, not answering one of them.
      const kept =
        value === true &&
        keys.every((key) => commitment.keys.includes(key)) &&
        commitmentStatus(commitment, changed, entry.date, { date: entry.date, time: "00:00" }) ===
          "done";
      return kept ? commitment.implies.reduce(implyPrinciple, changed) : changed;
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
        ) : priorities ? (
          t(allDone ? "day.allPrioritiesDone" : "day.noPriority")
        ) : null}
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
                  <CommitInput
                    type="text"
                    aria-label={t("answer.reasonFor", {
                      name: single ? commitment.label : principleLabel(key),
                    })}
                    value={entry.principleDetails?.[key]?.reason ?? ""}
                    onCommit={(reason) =>
                      void save((current) => updatePrincipleDetail(current, key, { reason }))
                    }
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
