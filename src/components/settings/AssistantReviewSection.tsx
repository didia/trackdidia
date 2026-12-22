import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { subscribeAssistantChange } from "../../app/assistant-change";
import { PROPOSAL_DAYS } from "../../domain/assistant/limits";
import {
  type AssistantMeasures,
  assistantMeasures,
  MEASURE_DAYS,
} from "../../domain/assistant/measures";
import {
  type AssistantReview,
  assistantReview,
  decidedSince,
} from "../../domain/assistant/refusals";
import { addDays, atLocalNoon, getTodayDate } from "../../lib/date";
import { proposalExpiry } from "../../lib/ai/proposals/expiry";
import { readEveningTimings } from "../../lib/assistant/evening-timing";
import { logDebug } from "../../lib/debug";
import { EarnedAutonomy } from "../assistant/EarnedAutonomy";
import { SectionCard } from "../SectionCard";

const REVIEW_DAYS = 30;
/** How far back coach suggestions are looked at for one that should have expired. */
const COACH_DAYS = 120;
const COACH_MESSAGES = 5_000;

const percent = (share: number | null): string =>
  share === null ? "—" : `${Math.round(share * 100)} %`;

/** What became of the assistant's work lately. Time saved is not estimated. */
export const AssistantReviewSection = () => {
  const { t } = useTranslation("settings");
  const { repository, settings } = useAppContext();
  const [review, setReview] = useState<AssistantReview | null>(null);
  const enabled = settings.llmBridgeEnabled;
  const [measures, setMeasures] = useState<AssistantMeasures | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      const today = getTodayDate();
      const sinceIso = atLocalNoon(addDays(today, -COACH_DAYS)).toISOString();
      const [entries, actions, runs, clients, proposals, messages] = await Promise.all([
        repository.listDailyEntriesInRange(addDays(today, -(MEASURE_DAYS - 1)), today),
        // All that is waiting or was decided, however old the suggestion.
        repository.listAssistantActions(),
        repository.listAssistantRuns(),
        repository.listAssistantClients(),
        repository.listAiProposalsSince(sinceIso),
        repository.listAiMessagesSince(sinceIso, COACH_MESSAGES),
      ]);
      const byId = new Map(messages.map((message) => [message.id, message]));
      if (cancelled) return;
      setMeasures(
        assistantMeasures({
          today,
          now: new Date().toISOString(),
          closedDates: entries
            .filter((entry) => entry.status === "closed")
            .map((entry) => entry.date),
          timings: readEveningTimings(),
          actions,
          runs,
          routineIds: new Set(
            clients.filter((client) => client.preset === "loop").map((client) => client.id),
          ),
          overdueCoach: proposals.filter(
            (proposal) =>
              proposal.status === "pending" &&
              proposalExpiry(proposal, byId.get(proposal.messageId) ?? null, today).expired,
          ).length,
        }),
      );
    };
    const again = () =>
      void load().catch((error) =>
        logDebug("warn", "settings.review", "Failed to measure the assistant", error),
      );
    again();
    const stop = subscribeAssistantChange(again);
    return () => {
      cancelled = true;
      stop();
    };
  }, [repository, enabled]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = () =>
      repository
        .listAssistantActions({
          // A suggestion can be decided up to `PROPOSAL_DAYS` after it was made.
          createdAfter: atLocalNoon(
            addDays(getTodayDate(), -(REVIEW_DAYS + PROPOSAL_DAYS)),
          ).toISOString(),
        })
        .then((actions) => {
          if (cancelled) return;
          setReview(assistantReview(decidedSince(actions, addDays(getTodayDate(), -REVIEW_DAYS))));
        })
        .catch((error) => logDebug("warn", "settings.review", "Failed to read actions", error));
    void load();
    const stop = subscribeAssistantChange(load);
    return () => {
      cancelled = true;
      stop();
    };
  }, [repository, enabled]);

  if (!enabled || !review) return null;

  return (
    <SectionCard title={t("review.title")} subtitle={t("review.subtitle", { days: REVIEW_DAYS })}>
      <dl className="presence-list">
        {(["applied", "accepted", "refused", "expired", "undone"] as const).map((key) => (
          <div key={key}>
            <dt>{t(`review.${key}`)}</dt>
            <dd>{review[key]}</dd>
          </div>
        ))}
      </dl>
      {measures ? (
        <>
          <p className="field-card__helper">{t("review.measures", { days: MEASURE_DAYS })}</p>
          <dl className="presence-list">
            {(
              [
                ["closedPerWeek", measures.closedPerWeek.toLocaleString("fr-CA")],
                [
                  "medianClose",
                  measures.medianCloseMinutes === null
                    ? "—"
                    : t("review.minutes", {
                        value: measures.medianCloseMinutes.toLocaleString("fr-CA"),
                      }),
                ],
                ["overdue", String(measures.overdue)],
                ["acceptedShare", percent(measures.acceptedShare)],
                ["undoneShare", percent(measures.undoneShare)],
                ["eveningSuccess", percent(measures.eveningSuccessShare)],
              ] as const
            ).map(([key, value]) => (
              <div key={key}>
                <dt>{t(`review.${key}`)}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
      <EarnedAutonomy />
    </SectionCard>
  );
};
