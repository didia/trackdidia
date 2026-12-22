import { useTranslation } from "react-i18next";
import type { ProposalDecisions } from "../app/use-proposal-decisions";
import type { AiMessage, AiProposal } from "../domain/types";
import { decodeProposal } from "../lib/ai/proposals/payloads";
import { ProposalList, type ProposalSurface } from "./ProposalList";

const isSectionDraft = (proposal: AiProposal) => proposal.type === "review_section_draft";

/** Suggestions that are not tied to one ritual section; those show inside their section. */
export const outsideSections = (proposals: AiProposal[] = []) =>
  proposals.filter((proposal) => !isSectionDraft(proposal));

/** The coach's draft for one ritual section, folded so the section is read and written first. */
export const SectionDraft = ({
  sectionKey,
  surface,
  proposals = [],
  decisions,
  message,
}: {
  sectionKey: string;
  surface: ProposalSurface;
  proposals: AiProposal[] | undefined;
  decisions: ProposalDecisions;
  message?: AiMessage | null;
}) => {
  const { t } = useTranslation("coach");
  const drafts = proposals.filter((proposal) => {
    const decoded = isSectionDraft(proposal) ? decodeProposal(proposal) : null;
    return (
      proposal.status === "pending" &&
      decoded?.type === "review_section_draft" &&
      decoded.payload.sectionKey === sectionKey
    );
  });

  return drafts.length === 0 ? null : (
    <details className="goal-details">
      <summary>{t("sectionDraft")}</summary>
      <ProposalList surface={surface} proposals={drafts} decisions={decisions} message={message} />
    </details>
  );
};
