import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { AssistantInbox } from "../../app/use-assistant-inbox";
import type { AiProposal } from "../../domain/types";
import { proposalPreviewText } from "../../lib/ai/proposals/apply-proposal";

/** These need the draft of their review to be accepted: they are decided there. */
const REVIEW_BOUND: Partial<Record<AiProposal["type"], string>> = {
  review_section_draft: "/semaine",
  goal_evaluation: "/mois",
};

/** The in-app coach's suggestions, in the same list as the assistant's. */
export const CoachList = ({
  proposals,
  inbox,
}: {
  proposals: AiProposal[];
  inbox: AssistantInbox;
}) => {
  const { t } = useTranslation("assistant");
  if (proposals.length === 0) return null;
  return (
    <section aria-label={t("coach.title")}>
      <h3>
        {t("coach.title")} ({proposals.length})
      </h3>
      {proposals.map((proposal) => {
        const reviewRoute = REVIEW_BOUND[proposal.type];
        const text = proposalPreviewText(proposal);
        const busy = inbox.isBusy(proposal.id);
        return (
          <article className="assistant-card" key={proposal.id} aria-label={text}>
            <p>{text}</p>
            <p className="muted-copy">{t(`coach.type.${proposal.type}`)}</p>
            {inbox.notices[proposal.id] ? (
              <p className="banner" role="status">
                {t("notice.error")}
              </p>
            ) : null}
            <div className="form-actions">
              {reviewRoute ? (
                <Link className="button" to={reviewRoute}>
                  {t("coach.openReview")}
                </Link>
              ) : (
                <button
                  className="button button--primary"
                  type="button"
                  disabled={busy}
                  onClick={() => void inbox.acceptCoach(proposal)}
                >
                  {t("accept")}
                </button>
              )}
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => void inbox.dismissCoach(proposal)}
              >
                {t("refuse.label")}
              </button>
            </div>
          </article>
        );
      })}
    </section>
  );
};
