import type { BusyTimesSettings } from "../busy";
import type { DayPlanProposal, WorkHours } from "../day-plan";
import type { AutonomyGrants } from "../assistant/earned";
import type { MetricKey, PrincipleKey } from "./daily";
import type { AssistantAutonomyOverrides } from "../assistant/types";
import type { HealthMergePreferences } from "../health";
import type { WeightMilestonePlan } from "../weight-milestones";
import type { YearPlan } from "./commitments";
import type { AiPayloadScope, AiSurface, CatalogVerse } from "./ai";

/** How the principles are shown: chosen names, order and the ones no longer tracked. */
export interface PrincipleSettings {
  names: Partial<Record<PrincipleKey, string>>;
  order: PrincipleKey[];
  hidden: PrincipleKey[];
}

/** One year's list of principles or metrics: what was added, renamed, reordered and left out. */
export interface ListSettings<Key extends string> {
  names: Partial<Record<Key, string>>;
  order: Key[];
  hidden: Key[];
  /** `updatedAt` settles two laptops that define the same key differently. */
  added: Array<{ key: Key; label: string; unit?: string; updatedAt?: string }>;
}

export interface YearList {
  principles: ListSettings<PrincipleKey>;
  metrics: ListSettings<MetricKey>;
  /** When each list was last written: laptops merge them, year by year, each on its own. */
  principlesUpdatedAt?: string;
  metricsUpdatedAt?: string;
}

/** Who answers AI requests: OpenRouter with its key, or a subscription through its own tool. */
export type AiProviderId = "openrouter" | "claude" | "chatgpt";

export interface AppSettings {
  language: "fr";
  storageMode: "sqlite";
  aiEnabled: boolean;
  aiApiKey: string;
  aiBaseUrl: string;
  aiModel: string;
  aiPayloadScope: AiPayloadScope;
  aiSurfaceModels: Partial<Record<AiSurface, string>>;
  aiProvider: AiProviderId;
  /** Model for the Claude subscription. The OpenRouter models above do not apply to it. */
  aiClaudeModel: string;
  /** Model for the ChatGPT subscription; empty for Codex's own default. */
  aiChatgptModel: string;
  aiMaxTokens: number;
  aiTimeoutMs: number;
  aiMemoryEnabled: boolean;
  aiPulseEnabled: boolean;
  aiPulseSlots: number[];
  aiPulseNotifyEnabled: boolean;
  aiPulseNotifyDays: number[];
  aiPulseMaxNotificationsPerDay: number;
  /** Feature flag for the "Pasteur IA" verse-of-the-day card on Today. Works without AI. */
  aiPastorEnabled: boolean;
  /**
   * User-added verses, in the same shape as `verses.json`, merged with the checked-in catalog
   * at read time (`buildCatalogWithCustomVerses`). Populated via "Ajouter à ma liste" on an
   * off-list pick; never includes verse text the app itself generated (see `CatalogVerse`).
   */
  aiPastorCustomVerses: CatalogVerse[];
  /** Rough USD estimate per 1M tokens (prompt + completion combined). OpenRouter pricing varies by model. */
  aiCostPerMillionTokens: number;
  /** ISO timestamps keyed by local YYYY-MM-DD for first app open anchoring. */
  aiPulseFirstOpenAt: Record<string, string>;
  rescuetimeApiKey: string;
  autoBackupEnabled: boolean;
  autoBackupIntervalHours: number;
  backupDestinationDir: string;
  lastBackupAt: string;
  lastBackupPath: string;
  gtdImportDoneAt: string;
  gtdReferencesMigrationDoneAt: string;
  gtdScheduledNormalizationDoneAt: string;
  gtdRecurringCollapseDoneAt: string;
  /** ISO timestamp set after the one-shot Dimanche-notes move onto the following week. */
  dimancheNotesRelocatedAt: string;
  /** ISO timestamp set after the one-shot 700 → current default `aiMaxTokens` upgrade. */
  aiMaxTokensUpgradeDoneAt: string;
  relationshipDrawsEnabled: boolean;
  relationshipDrawChildrenActivities: string[];
  relationshipDrawSpouseActivities: string[];
  relationshipDrawChildrenProcessedDate: string;
  relationshipDrawSpouseProcessedDate: string;
  previousDayReviewDoneDate: string;
  /** Review reminders dismissed with "Passer", as `kind:period`. */
  skippedReviews: string[];
  /** The "Bien démarrer" list on Today was closed. */
  setupDismissed: boolean;
  /** The intention written in the yearly review, keyed by the year it is for. */
  yearIntentions: Record<string, string>;
  /** Up to three tasks picked for `date`; ignored on any other day. Kept on this device. */
  todayPriorities: { date: string; taskIds: string[] };
  /** Texts of the daily quotes marked as favourites. */
  favoriteQuotes: string[];
  /** Pomodoro lengths in minutes. Kept on this device. */
  pomodoroMinutes: { focus: number; short_break: number; long_break: number };
  /** Picked ahead for a day to come (see `prioritiesFor`). Kept on this device. */
  upcomingPriorities: { date: string; taskIds: string[] };
  /** Annual goal id to the project that moves it forward. */
  goalProjectLinks: Record<string, string>;
  principles: PrincipleSettings;
  /**
   * Lists chosen per year, keyed "2027". A year without one uses the closest earlier year, and
   * the years before the first one use `principles` and the built-in metrics.
   */
  yearLists: Record<string, YearList>;
  /** Commitments, aims and weekly hours per year, keyed "2027"; see `domain/commitments.ts`. */
  yearPlans: Record<string, YearPlan>;
  /** Feature flag; nav entry and bootstrap work stay hidden while false. */
  financeEnabled: boolean;
  financeBaseCurrency: string;
  financeAiCategorizationEnabled: boolean;
  /** Read statement PDFs with the AI as well as the local parser (opt-in; sends a masked excerpt). */
  financeAiStatementEnabled: boolean;
  financeAiAutoApplyEnabled: boolean;
  financeAiAutoApplyMinConfidence: number;
  financeAlertsOnToday: boolean;
  financeCoachContextEnabled: boolean;
  financeNotifyRunout: boolean;
  financeSafetyBufferMinor: number;
  /** ISO timestamp set after the one-shot default category taxonomy seed. */
  financeCategoriesSeededAt: string;
  /** Local MCP endpoint that lets an LLM client add tasks. Off by default; desktop only. */
  llmBridgeEnabled: boolean;
  llmBridgePort: number;
  /** Bearer token for the local MCP endpoint. Stored in the settings row; never log it. */
  llmBridgeToken: string;
  /** Contexts whose tasks and projects no bridge client may see. Per computer. */
  llmBridgeExcludedContextIds: string[];
  /** Finance accounts no assistant client is told about. Per computer. */
  assistantHiddenFinanceAccountIds: string[];
  /** Refuses every assistant write at once. */
  assistantPaused: boolean;
  /** Autonomy levels the user changed; see `domain/assistant/policy.ts`. */
  assistantAutonomy: AssistantAutonomyOverrides;
  /** When you let routines do one kind of change by themselves; see `domain/assistant/earned.ts`. */
  assistantAutonomyGrants: AutonomyGrants;
  /** When you took a kind back: answers from before no longer earn it. */
  assistantAutonomyResets: AutonomyGrants;
  assistantLoopsEnabled: boolean;
  /** Local `HH:mm` of the evening loop, and of the Sunday one. */
  assistantEveningTime: string;
  /** When you are taken, from the optional Google free/busy connection. Device only. */
  busyTimes: BusyTimesSettings;
  /** The hours a day plan may fill. */
  workHours: WorkHours;
  /** The order the assistant proposed for one day. */
  dayPlanProposal: DayPlanProposal;
  /** A plan agreed for a day to come, kept apart so that it does not replace today's. */
  upcomingDayPlan: DayPlanProposal;
  assistantWeeklyTime: string;
  /** Local `HH:mm` the user means to wake by; empty when not set. */
  wakeTimeTarget: string;
  /** The day the restart screen was last finished; empty when never. */
  repriseDoneOn: string;
  /** Desktop only: closing the window hides it to the system tray instead of quitting. */
  runInTray: boolean;
  /** Desktop only: launch TrackDidia when the user logs in (macOS LaunchAgent). */
  launchAtLogin: boolean;
  /**
   * EXPERIMENTAL multi-device sync, off by default and reachable only with debug mode on. Every
   * `sync*` key and this flag are device-local: they are never part of a change set. The personal
   * sync folder is `backupDestinationDir`.
   */
  multiDeviceSyncEnabled: boolean;
  /** The device profile. Only `"personal"` is supported; a stored `"work"` is refused by sync. */
  syncProfile: "personal" | "work";
  /** Device-local marker that the first-run profile decision was made. */
  profileDecisionMadeAt: string;
  /** The shared GTD folder (visible to personal and work laptops). Empty until chosen. */
  syncGtdFolderDir: string;
  /** How this laptop is named to its peers. */
  syncDeviceName: string;
  /**
   * Per-metric source precedence for Oura / Google Health data. Always complete after
   * `normalizeAppSettings`. Device-local like all health data; see docs/health-sources.md.
   */
  healthMergePreferences: HealthMergePreferences;
  /**
   * The weight objective, its milestones and the rewards won; `null` when none is set.
   * Device-local like all health data; see `domain/weight-milestones.ts`.
   */
  weightMilestones: WeightMilestonePlan | null;
  /** IANA zone of the RescueTime account: its timestamps are local wall time. */
  timeAllocationTimeZone: string;
  /** Days up to this age are "recent": uncertain time is left to the user to check. */
  timeAllocationRecentDays: number;
  /** How long window titles are kept with a confirmed entry. 0: never stored. */
  timeAllocationEvidenceRetentionDays: number;
  /** Absolute paths of local git repositories whose commits help attribute time. */
  timeAllocationGitRepos: string[];
  /** Opt-in: allows sending redacted window titles of unattributed time to the AI provider. */
  timeAllocationAiEnabled: boolean;
}
