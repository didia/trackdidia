import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { type AssistantInbox, coachProposalDate } from "../../app/use-assistant-inbox";
import type { AiProposal, AiSurface } from "../../domain/types";
import { proposalPreviewText } from "../../lib/ai/proposals/apply-proposal";
import { decodeProposal } from "../../lib/ai/proposals/payloads";
import { formatDateMedium } from "../../lib/date";

/** These need the draft of their review to be accepted: they are decided there. */
const reviewRouteOf = (proposal: AiProposal, surface: AiSurface | undefined): string | null => {
  if (proposal.type === "goal_evaluation") return "/mois";
  if (proposal.type !== "review_section_draft") return null;
  return surface === "monthly_synthesis" ? "/mois" : "/semaine";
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
  const { data } = inbox;
  if (!data || proposals.length === 0) return null;

  /** A task suggestion names its task, even when the coach did not. */
  const textOf = (proposal: AiProposal): string => {
    const decoded = decodeProposal(proposal);
    const text = proposalPreviewText(proposal);
    if (decoded.type !== "gtd_action") return text;
    const title = decoded.payload.taskTitle ?? data.tasks.get(decoded.payload.taskId)?.title;
    return title ? `${title} : ${text}` : text;
  };

  return (
    <section aria-label={t("coach.title")}>
      <h3>
        {t("coach.title")} ({proposals.length})
      </h3>
      {proposals.map((proposal) => {
        const message = data.messages.get(proposal.messageId);
        const reviewRoute = reviewRouteOf(proposal, message?.surface);
        const text = textOf(proposal);
        const busy = inbox.isBusy(proposal.id);
        const isNoteDraft =
          proposal.type === "intention_draft" || proposal.type === "tomorrow_focus_draft";
        const replaced = data.replacedNotes.get(proposal.id);
        return (
          <article className="assistant-card" key={proposal.id} aria-label={text}>
            <p>{text}</p>
            <p className="muted-copy">
              {t(`coach.type.${proposal.type}`)}
              {isNoteDraft
                ? ` · ${t("coach.forDate", {
                    date: formatDateMedium(coachProposalDate(message)),
                  })}`
                : ""}
            </p>
            {replaced ? (
              <p className="muted-copy">{t("coach.replaces", { text: replaced })}</p>
            ) : null}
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
