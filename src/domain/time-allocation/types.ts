/**
 * "Remplir ma journée": turning RescueTime activity into proposed time entries.
 *
 * Proposals are computed in memory and never persisted; only entries the user confirms are stored.
 * See docs/time-allocation.md.
 */

export type AllocationReason =
  | "manual"
  | "rule"
  | "history"
  | "pomodoro"
  | "commit"
  | "heuristic"
  | "neighbour"
  | "ai";

/** Why a run of slots is left out of work time. */
export type IgnoredReason = "manual" | "rule" | "history" | "leisure";

export type AllocationConfidence = "high" | "medium" | "low";

export type TimeEntryKind = "work" | "ignored";

export const TIME_ALLOCATION_RULE_FIELDS = [
  "app",
  "domain",
  "title",
  "channel",
  "repo",
  "file",
] as const;
export type TimeAllocationRuleField = (typeof TIME_ALLOCATION_RULE_FIELDS)[number];

export type TimeAllocationRuleAction = "assign" | "ignore";

/** What a slot is spent on. A task without a project has `projectId: null` and a `taskId`. */
export interface AllocationTarget {
  projectId: string | null;
  taskId: string | null;
}

export interface TimeAllocationRule {
  id: string;
  field: TimeAllocationRuleField;
  pattern: string;
  action: TimeAllocationRuleAction;
  projectId: string | null;
  taskId: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TimeAllocationRuleInput {
  id?: string;
  field: TimeAllocationRuleField;
  pattern: string;
  action: TimeAllocationRuleAction;
  projectId?: string | null;
  taskId?: string | null;
  enabled?: boolean;
}

/** What was on screen, kept with a confirmed entry only within the retention window. */
export interface TimeEntryEvidence {
  apps: string[];
  domains: string[];
  titles: string[];
  channels: string[];
  repos: string[];
  files: string[];
  commits: string[];
}

export interface TimeEntry {
  id: string;
  /** `YYYY-MM-DD` in the account time zone. */
  date: string;
  /** UTC ISO instants. */
  startAt: string;
  endAt: string;
  projectId: string | null;
  taskId: string | null;
  kind: TimeEntryKind;
  reason: AllocationReason;
  reasonDetail: string;
  confidence: AllocationConfidence;
  /** Compact signal keys (`domain:linear.app`, `repo:name`, ...) with their seconds. */
  signals: Record<string, number>;
  evidence: TimeEntryEvidence | null;
  batchId: string;
  createdAt: string;
  updatedAt: string;
}

export type TimeEntryDraft = Omit<TimeEntry, "id" | "batchId" | "createdAt" | "updatedAt">;

/** One row of RescueTime interval data. `wallTime` is local time in the account time zone. */
export interface ActivityRow {
  /** `YYYY-MM-DDTHH:MM:SS`, no offset. */
  wallTime: string;
  seconds: number;
  people: number;
  activity: string;
  document: string;
  category: string;
  productivity: number;
}

export interface GitCommit {
  /** Repository name (from the origin slug, else the directory name). */
  repo: string;
  /** `owner/name` when the origin remote is on GitHub. */
  slug: string | null;
  authoredAt: string;
  subject: string;
}

export interface AllocationProject {
  id: string;
  title: string;
  status: string;
}

export interface AllocationTask {
  id: string;
  title: string;
  notes: string;
  projectId: string | null;
}

export interface AllocationPomodoroSegment {
  taskId: string | null;
  startedAt: string;
  endedAt: string;
}

/** Everything the engine needs for one day. It carries no settings and therefore no secret. */
export interface AllocationDayInput {
  date: string;
  /** Today in the account time zone; decides between the two modes. */
  today: string;
  timeZone: string;
  recentDays: number;
  rows: ActivityRow[];
  projects: AllocationProject[];
  tasks: AllocationTask[];
  /** Tasks scheduled, completed or worked on that day: their words are keyword hints. */
  dayTaskIds: string[];
  pomodoro: AllocationPomodoroSegment[];
  commits: GitCommit[];
  rules: TimeAllocationRule[];
  /** Confirmed entries around the day. Their slots are never proposed again. */
  entries: TimeEntry[];
  /** Confirmed entries used to learn which signals belong to which project. */
  history: TimeEntry[];
}

export type SlotOverride =
  | { kind: "assign"; projectId: string | null; taskId: string | null }
  | { kind: "ignore" };

export interface AiSlotSuggestion {
  projectId: string | null;
  ignore: boolean;
}

export interface AllocationOptions {
  /** Corrections made in the preview, keyed by slot start (UTC ISO). */
  overrides?: Readonly<Record<string, SlotOverride>>;
  /** Suggestions from the optional LLM, keyed by slot start (UTC ISO). */
  aiSuggestions?: Readonly<Record<string, AiSlotSuggestion>>;
}

export type AllocationMode = "past" | "recent";

export interface ScreenItem {
  app: string | null;
  domain: string | null;
  title: string | null;
  channel: string | null;
  isDirectMessage: boolean;
  /** The title may name people; it is never sent to the AI provider. */
  isPrivateConversation: boolean;
  repo: string | null;
  file: string | null;
  seconds: number;
}

export interface AllocationSuggestion {
  target: AllocationTarget | null;
  ignore: boolean;
  reason: AllocationReason;
  detail: string;
  confidence: AllocationConfidence;
}

interface SlotRun {
  /** Slot start of the run, also its identity in the preview. */
  id: string;
  startAt: string;
  endAt: string;
  minutes: number;
  /** Imported RescueTime seconds inside the run. */
  trackedSeconds: number;
  slotStarts: string[];
  evidence: TimeEntryEvidence;
  signals: Record<string, number>;
  onScreen: ScreenItem[];
}

export interface ProposedBlock extends SlotRun {
  projectId: string | null;
  taskId: string | null;
  reason: AllocationReason;
  /** Stored with the entry, so it never holds text read in a title. */
  reasonDetail: string;
  confidence: AllocationConfidence;
  /**
   * Every slot with activity is high-confidence evidence for this project: nothing in the block was
   * guessed. `confidence` is only the most common one.
   */
  certain: boolean;
  /** Every distinct reason that contributed, strongest first. */
  reasons: { reason: AllocationReason; detail: string; minutes: number }[];
}

export interface ReviewItem extends SlotRun {
  suggestion: AllocationSuggestion | null;
}

export interface IgnoredRun extends SlotRun {
  reason: IgnoredReason;
  detail: string;
  /** What to store instead of `detail`. */
  storedDetail?: string;
  /** True when the user asked for it (rule or correction): only those are written on confirm. */
  explicit: boolean;
}

export interface ProjectTotal {
  key: string;
  projectId: string | null;
  taskId: string | null;
  minutes: number;
  trackedSeconds: number;
}

/** `importedSeconds` is always the sum of the five other buckets. */
export interface Reconciliation {
  importedSeconds: number;
  assignedSeconds: number;
  reviewSeconds: number;
  ignoredSeconds: number;
  confirmedSeconds: number;
  idleSeconds: number;
}

export interface DayProposal {
  date: string;
  timeZone: string;
  mode: AllocationMode;
  blocks: ProposedBlock[];
  review: ReviewItem[];
  ignored: IgnoredRun[];
  totals: ProjectTotal[];
  reconciliation: Reconciliation;
}
