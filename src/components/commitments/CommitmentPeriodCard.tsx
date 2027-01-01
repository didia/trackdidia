import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { useAsyncResource } from "../../app/use-latest-request";
import {
  adherenceTargetFor,
  buildAims,
  buildCommitmentPeriod,
  yearPlanFor,
} from "../../domain/commitments";
import { principlesFor } from "../../domain/definitions";
import type { DailyEntry, PrincipleKey } from "../../domain/types";
import { t as translate } from "../../i18n";
import { addDays, formatDateShort, toLocalTimeInputValue } from "../../lib/date";
import { SectionCard } from "../SectionCard";
import { Figures } from "./Figures";

const DIMENSIONS = ["spirituelle", "physique", "sociale", "intellectuelle", "global"] as const;

const frictionCounts = (entries: readonly DailyEntry[]): Array<[string, number]> => {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const [key, detail] of Object.entries(entry.principleDetails ?? {})) {
      // A cause belongs to a miss: it counts only while the answer is still "no".
      if (entry.principleChecks[key as PrincipleKey] !== false) continue;
      for (const tag of detail?.friction ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts].sort((left, right) => right[1] - left[1]);
};

/** The commitments of a week or a month: every decision counted once, gaps shown as gaps. */
export const CommitmentPeriodCard = ({
  kind,
  start,
  end = addDays(start, 6),
}: {
  kind: "week" | "month";
  start: string;
  end?: string;
}) => {
  const { t } = useTranslation("commitments");
  const { repository, settings, calendarDay } = useAppContext();
  const { data, error } = useAsyncResource(`${start}|${end}`, async () => ({
    start,
    entries: await repository.listDailyEntriesInRange(start, end),
  }));

  const dates: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) {
    if (yearPlanFor(settings.yearPlans, date)) dates.push(date);
  }
  // The daily figures need commitments; a week's aims and questions stand on their own.
  const committed = dates.filter(
    (date) => yearPlanFor(settings.yearPlans, date)?.commitments.length,
  );
  const first = dates.length > 0 ? yearPlanFor(settings.yearPlans, dates[0]) : null;
  const questions = kind === "week" ? (first?.reviewQuestions ?? []) : [];
  const aimed = kind === "week" && (first?.aims.length ?? 0) > 0;
  if (committed.length === 0 && !aimed && questions.length === 0) return null;
  const title = t(kind === "week" ? "period.weekTitle" : "period.monthTitle");
  if (error) {
    return (
      <SectionCard title={title}>
        <p role="alert">{t("period.loadError")}</p>
      </SectionCard>
    );
  }
  if (!data || data.start !== start) return null;

  const { rows, total, recovery, leastConsistent } = buildCommitmentPeriod(
    settings.yearPlans,
    data.entries,
    dates,
    { date: calendarDay, time: toLocalTimeInputValue(new Date().toISOString()) },
  );
  // A principle hidden that year and read by no commitment cannot be answered: no aim to miss.
  const answerable = new Set<string>([
    ...principlesFor(dates[0] ?? start).map(({ key }) => key),
    ...(first?.commitments.flatMap(({ keys }) => keys) ?? []),
  ]);
  const aims =
    kind === "week"
      ? buildAims(settings.yearPlans, data.entries, start).filter(({ key }) => answerable.has(key))
      : [];
  if (committed.length === 0 && aims.length === 0 && questions.length === 0) return null;
  const friction = frictionCounts(data.entries);

  return (
    <SectionCard title={title} subtitle={t("period.subtitle")}>
      {committed.length > 0 ? (
        <Figures
          tally={total}
          target={adherenceTargetFor(settings.yearPlans, committed[0])}
          recovery={recovery}
        />
      ) : null}
      {DIMENSIONS.map((dimension) => {
        const group = rows.filter(({ commitment }) => commitment.dimension === dimension);
        return group.length === 0 ? null : (
          <section key={dimension}>
            <h3 className="schedule-section__title">{t(`period.dimension.${dimension}`)}</h3>
            <ul className="commitment-trends">
              {group.map(({ commitment, days, tally }) => (
                <li key={commitment.id}>
                  <span>{commitment.label}</span>
                  <span className="commitment-trends__days">
                    {days.map(({ date, status }) => (
                      <i
                        key={date}
                        data-status={status}
                        title={`${formatDateShort(date)} : ${t(`status.${status}`)}`}
                      />
                    ))}
                  </span>
                  <strong>
                    {tally.done + tally.missed === 0
                      ? "—"
                      : t("period.kept", {
                          done: tally.done,
                          recorded: tally.done + tally.missed,
                        })}
                  </strong>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {leastConsistent ? <p>{t("period.least", { label: leastConsistent.label })}</p> : null}
      {friction.length > 0 ? (
        <p>
          {t("period.friction", {
            tags: friction
              .map(([tag, count]) => t("period.frictionItem", { tag, count }))
              .join(", "),
          })}
        </p>
      ) : null}
      {aims.length > 0 ? (
        <section>
          <h3 className="schedule-section__title">{t("period.aims")}</h3>
          <div className="commitment-figures">
            {aims.map(({ key, count, target }) => (
              <article key={key} className="status-card">
                <span>{translate(`${key}.label`, { ns: "principles" })}</span>
                <strong>{t("period.aim", { count, target })}</strong>
              </article>
            ))}
          </div>
        </section>
      ) : null}
      {questions.length > 0 ? (
        <details className="goal-details">
          <summary>{t("period.questions")}</summary>
          <ol>
            {questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ol>
        </details>
      ) : null}
    </SectionCard>
  );
};
