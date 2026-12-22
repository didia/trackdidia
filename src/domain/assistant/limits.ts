/** Limits in code: no setting, client or model can exceed them. */
export const MAX_CHANGES_PER_CALL = 20;
export const MAX_APPLIED_PER_RUN = 40;
export const MAX_PROPOSED_PER_RUN = 10;
export const MAX_OPEN_QUESTIONS_PER_RUN = 3;
/** Across runs, so that opening runs gives no more room. Inbox captures are not counted. */
export const MAX_APPLIED_PER_DAY = 100;
export const MAX_PROPOSED_PER_DAY = 40;
/** A request touching more existing tasks than this becomes a proposal, whatever its level. */
export const MAX_EXISTING_TASKS_APPLIED = 5;
/** More transactions of one merchant than this with the same new category become a proposal. */
export const MAX_MERCHANT_TRANSACTIONS_APPLIED = 50;
/** Transactions categorized in a day, however they group by merchant. */
export const MAX_CATEGORIZATIONS_APPLIED_PER_DAY = 500;
export const MAX_CATEGORIZATIONS_PROPOSED_PER_DAY = 100;
/** An open run with no call for this long is abandoned. */
export const RUN_IDLE_MINUTES = 30;
/** The journal keeps old values (which end undo) for this long. */
export const UNDO_RETENTION_DAYS = 30;
export const ACTION_RETENTION_DAYS = 365;
/** A proposal nobody decided expires after this long. */
export const PROPOSAL_DAYS = 7;
export const MAX_REASON_LENGTH = 300;
export const MAX_RUN_SUMMARY_LENGTH = 500;
