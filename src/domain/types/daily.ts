import type { HealthSource } from "../health";
import type { PrincipleDetail } from "./commitments";

export type DailyStatus = "not_started" | "morning_done" | "closed";

export type MetricKey =
  | "course"
  | "marche"
  | "depenseCalorique"
  | "pushups"
  | "qualiteSommeil"
  | "tempsEcranTelephone"
  | "pomodoris"
  | "tachesDebut"
  | "tachesFin"
  | "tachesAjoutes"
  | "tachesRealises"
  /** A metric added by the user. */
  | `custom_${string}`;

export type PrincipleKey =
  | "priereDuMatin"
  | "oxytocineDuMatin"
  | "avoirLuMesPrincipes"
  | "ecriture"
  | "apprentissage"
  | "managedSolitude"
  | "respectDeVieCommeJesus"
  | "retroJournalier"
  | "tempsDeQualiteAvecEnfants"
  | "priereDuSoir"
  | "attentionAMonEpouse"
  | "respectTrc"
  | "respectReveil"
  | "objectifsAtteints"
  /** A principle added by the user. */
  | `custom_${string}`;

export type DailyMetrics = Record<MetricKey, number | null>;
export type PrincipleChecks = Record<PrincipleKey, boolean | null>;
/** `not_applicable` clears the answer and takes the principle out of the day's denominators. */
export type PrincipleAnswer = boolean | null | "not_applicable";
export type PrincipleDetails = Partial<Record<PrincipleKey, PrincipleDetail | null>>;
export type SuggestedMetrics = Partial<Record<MetricKey, number | null>>;

/** Where a health-derived suggested value came from (see `src/domain/health-suggestions.ts`). */
export interface HealthSuggestionProvenance {
  source: HealthSource;
  /** The other source reports a materially different value. */
  disagreement: boolean;
}

export interface DailyEntry {
  date: string;
  status: DailyStatus;
  metrics: DailyMetrics;
  suggestedMetrics?: SuggestedMetrics;
  /** Set only for metrics whose suggested value comes from a health source. Never persisted. */
  healthSuggestions?: Partial<Record<MetricKey, HealthSuggestionProvenance>>;
  principleChecks: PrincipleChecks;
  /** Beside an answer: not applicable and why, or what followed a miss. Null once cleared. */
  principleDetails?: PrincipleDetails;
  /** Answers filled in without a tap, until they are saved. Never persisted. */
  impliedAnswers?: PrincipleKey[];
  morningIntention: string;
  nightReflection: string;
  tomorrowFocus: string;
  updatedAt: string;
}
