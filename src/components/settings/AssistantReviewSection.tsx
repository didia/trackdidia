import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../app/app-context";
import { subscribeAssistantChange } from "../../app/assistant-change";
import { PROPOSAL_DAYS } from "../../domain/assistant/limits";
import {
  type AssistantReview,
  assistantReview,
  decidedSince,
} from "../../domain/assistant/refusals";
import { addDays, atLocalNoon, getTodayDate } from "../../lib/date";
import { logDebug } from "../../lib/debug";
import { EarnedAutonomy } from "../assistant/EarnedAutonomy";
import { SectionCard } from "../SectionCard";

const REVIEW_DAYS = 30;

/** What became of the assistant's work lately. Time saved is not estimated. */
export const AssistantReviewSection = () => {
  const { t } = useTranslation("settings");
  const { repository, settings } = useAppContext();
  const [review, setReview] = useState<AssistantReview | null>(null);
  const enabled = settings.llmBridgeEnabled;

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
      <EarnedAutonomy />
    </SectionCard>
  );
};
