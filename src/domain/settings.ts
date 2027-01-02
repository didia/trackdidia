import { defaultBusyTimes, normalizeBusyTimes } from "./busy";
import {
  defaultDayPlanProposal,
  defaultWorkHours,
  normalizeDayPlanProposal,
  normalizeWorkHours,
} from "./day-plan";
import { normalizeYearPlans } from "./commitments";
import { normalizeAutonomyGrants } from "./assistant/earned";
import type { AppSettings } from "./types";
import { normalizeWeightMilestones } from "./weight-milestones";
import { tList } from "../i18n";
import { defaultHealthMergePreferences, normalizeHealthMergePreferences } from "./health";
import { normalizeAutonomyOverrides } from "./assistant/policy";
import { DEFAULT_ALLOCATION_TIME_ZONE, isValidTimeZone } from "./time-allocation/timezone";

export type SettingsUpdater = (current: AppSettings) => AppSettings;

export const defaultChildrenActivities = tList("childrenActivities", "relationship");
export const defaultSpouseActivities = tList("spouseActivities", "relationship");

export const DEFAULT_AI_MAX_TOKENS = 4_096;
/** Previous factory default, upgraded once at bootstrap when `aiMaxTokensUpgradeDoneAt` is empty. */
export const LEGACY_FACTORY_AI_MAX_TOKENS = 700;

export const applyLegacyAiMaxTokensUpgrade = (
  settings: AppSettings,
  nowIso: string,
): AppSettings | null => {
  if (settings.aiMaxTokensUpgradeDoneAt) {
    return null;
  }

  return {
    ...settings,
    aiMaxTokens:
      settings.aiMaxTokens === LEGACY_FACTORY_AI_MAX_TOKENS
        ? DEFAULT_AI_MAX_TOKENS
        : settings.aiMaxTokens,
    aiMaxTokensUpgradeDoneAt: nowIso,
  };
};

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-6";
/** The short list offered for the Claude subscription. */
export const CLAUDE_MODELS = [DEFAULT_CLAUDE_MODEL, "claude-sonnet-5-6", "claude-haiku-5-5"];

export const DEFAULT_LLM_BRIDGE_PORT = 47_821;

export const isValidLlmBridgePort = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1_024 && value <= 65_535;

export const DEFAULT_SYNC_DEVICE_NAME = "Cet ordinateur";
export const SYNC_DEVICE_NAME_MAX_LENGTH = 100;

export const DEFAULT_ALLOCATION_RECENT_DAYS = 7;
export const MAX_RECENT_DAYS = 365;
export const DEFAULT_EVIDENCE_RETENTION_DAYS = 30;
export const MAX_EVIDENCE_RETENTION_DAYS = 3_650;
export const MAX_GIT_REPOS = 30;

export const isDayCount = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;

export const defaultAppSettings = (): AppSettings => ({
  language: "fr",
  storageMode: "sqlite",
  aiEnabled: false,
  aiApiKey: "",
  aiBaseUrl: "https://openrouter.ai/api/v1",
  aiModel: "moonshotai/kimi-k2.6",
  aiPayloadScope: "full",
  aiSurfaceModels: {},
  aiProvider: "openrouter",
  aiClaudeModel: DEFAULT_CLAUDE_MODEL,
  aiChatgptModel: "",
  aiMaxTokens: DEFAULT_AI_MAX_TOKENS,
  aiTimeoutMs: 20_000,
  aiMemoryEnabled: true,
  aiPulseEnabled: true,
  aiPulseSlots: [5, 13, 20],
  aiPulseNotifyEnabled: true,
  aiPulseNotifyDays: [1, 2, 3, 4, 5],
  aiPulseMaxNotificationsPerDay: 2,
  aiPastorEnabled: false,
  aiPastorCustomVerses: [],
  aiCostPerMillionTokens: 1,
  aiPulseFirstOpenAt: {},
  rescuetimeApiKey: "",
  autoBackupEnabled: true,
  autoBackupIntervalHours: 24,
  backupDestinationDir: "",
  lastBackupAt: "",
  lastBackupPath: "",
  gtdImportDoneAt: "",
  gtdReferencesMigrationDoneAt: "",
  gtdScheduledNormalizationDoneAt: "",
  gtdRecurringCollapseDoneAt: "",
  dimancheNotesRelocatedAt: "",
  aiMaxTokensUpgradeDoneAt: "",
  relationshipDrawsEnabled: true,
  relationshipDrawChildrenActivities: [...defaultChildrenActivities],
  relationshipDrawSpouseActivities: [...defaultSpouseActivities],
  relationshipDrawChildrenProcessedDate: "",
  relationshipDrawSpouseProcessedDate: "",
  previousDayReviewDoneDate: "",
  skippedReviews: [],
  setupDismissed: false,
  yearIntentions: {},
  todayPriorities: { date: "", taskIds: [] },
  favoriteQuotes: [],
  pomodoroMinutes: { focus: 25, short_break: 5, long_break: 25 },
  upcomingPriorities: { date: "", taskIds: [] },
  goalProjectLinks: {},
  principles: { names: {}, order: [], hidden: [] },
  yearLists: {},
  yearPlans: {},
  financeEnabled: false,
  financeBaseCurrency: "CAD",
  financeAiCategorizationEnabled: false,
  financeAiStatementEnabled: false,
  financeAiAutoApplyEnabled: false,
  financeAiAutoApplyMinConfidence: 0.9,
  financeAlertsOnToday: true,
  financeCoachContextEnabled: false,
  financeNotifyRunout: true,
  financeSafetyBufferMinor: 0,
  financeCategoriesSeededAt: "",
  llmBridgeEnabled: false,
  llmBridgePort: DEFAULT_LLM_BRIDGE_PORT,
  llmBridgeToken: "",
  llmBridgeExcludedContextIds: [],
  assistantHiddenFinanceAccountIds: [],
  assistantPaused: false,
  assistantAutonomy: {},
  assistantAutonomyGrants: {},
  assistantAutonomyResets: {},
  assistantLoopsEnabled: false,
  assistantEveningTime: "20:30",
  assistantWeeklyTime: "08:00",
  wakeTimeTarget: "",
  repriseDoneOn: "",
  runInTray: false,
  launchAtLogin: false,
  multiDeviceSyncEnabled: false,
  syncProfile: "personal",
  profileDecisionMadeAt: "",
  syncGtdFolderDir: "",
  syncDeviceName: DEFAULT_SYNC_DEVICE_NAME,
  healthMergePreferences: defaultHealthMergePreferences(),
  weightMilestones: null,
  timeAllocationTimeZone: DEFAULT_ALLOCATION_TIME_ZONE,
  timeAllocationRecentDays: DEFAULT_ALLOCATION_RECENT_DAYS,
  timeAllocationEvidenceRetentionDays: DEFAULT_EVIDENCE_RETENTION_DAYS,
  timeAllocationGitRepos: [],
  timeAllocationAiEnabled: false,
  busyTimes: defaultBusyTimes(),
  workHours: defaultWorkHours(),
  dayPlanProposal: defaultDayPlanProposal(),
  upcomingDayPlan: defaultDayPlanProposal(),
});

const isClockTime = (value: unknown): value is string =>
  typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

const uniqueIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && id !== ""))]
    : [];

export const normalizeAppSettings = (
  settings: Partial<AppSettings>,
  defaults: AppSettings = defaultAppSettings(),
): AppSettings => ({
  ...defaults,
  ...settings,
  aiSurfaceModels:
    settings.aiSurfaceModels && typeof settings.aiSurfaceModels === "object"
      ? settings.aiSurfaceModels
      : defaults.aiSurfaceModels,
  aiProvider:
    settings.aiProvider === "claude" || settings.aiProvider === "chatgpt"
      ? settings.aiProvider
      : "openrouter",
  aiClaudeModel:
    typeof settings.aiClaudeModel === "string" && settings.aiClaudeModel.trim()
      ? settings.aiClaudeModel.trim()
      : defaults.aiClaudeModel,
  aiChatgptModel:
    typeof settings.aiChatgptModel === "string"
      ? settings.aiChatgptModel.trim()
      : defaults.aiChatgptModel,
  aiMaxTokens:
    typeof settings.aiMaxTokens === "number" && settings.aiMaxTokens > 0
      ? settings.aiMaxTokens
      : defaults.aiMaxTokens,
  aiTimeoutMs:
    typeof settings.aiTimeoutMs === "number" && settings.aiTimeoutMs > 0
      ? settings.aiTimeoutMs
      : defaults.aiTimeoutMs,
  relationshipDrawChildrenActivities: Array.isArray(settings.relationshipDrawChildrenActivities)
    ? settings.relationshipDrawChildrenActivities
    : defaults.relationshipDrawChildrenActivities,
  relationshipDrawSpouseActivities: Array.isArray(settings.relationshipDrawSpouseActivities)
    ? settings.relationshipDrawSpouseActivities
    : defaults.relationshipDrawSpouseActivities,
  principles: { ...defaults.principles, ...settings.principles },
  busyTimes: normalizeBusyTimes(settings.busyTimes),
  workHours: normalizeWorkHours(settings.workHours),
  dayPlanProposal: normalizeDayPlanProposal(settings.dayPlanProposal),
  upcomingDayPlan: normalizeDayPlanProposal(settings.upcomingDayPlan),
  yearLists: { ...settings.yearLists },
  yearPlans: normalizeYearPlans(settings.yearPlans),
  goalProjectLinks:
    settings.goalProjectLinks && typeof settings.goalProjectLinks === "object"
      ? settings.goalProjectLinks
      : defaults.goalProjectLinks,
  favoriteQuotes: Array.isArray(settings.favoriteQuotes)
    ? settings.favoriteQuotes
    : defaults.favoriteQuotes,
  pomodoroMinutes: { ...defaults.pomodoroMinutes, ...settings.pomodoroMinutes },
  todayPriorities: Array.isArray(settings.todayPriorities?.taskIds)
    ? (settings.todayPriorities as AppSettings["todayPriorities"])
    : defaults.todayPriorities,
  upcomingPriorities: Array.isArray(settings.upcomingPriorities?.taskIds)
    ? (settings.upcomingPriorities as AppSettings["upcomingPriorities"])
    : defaults.upcomingPriorities,
  yearIntentions:
    settings.yearIntentions && typeof settings.yearIntentions === "object"
      ? settings.yearIntentions
      : defaults.yearIntentions,
  setupDismissed: settings.setupDismissed === true,
  skippedReviews: Array.isArray(settings.skippedReviews)
    ? settings.skippedReviews
    : defaults.skippedReviews,
  aiPastorCustomVerses: Array.isArray(settings.aiPastorCustomVerses)
    ? settings.aiPastorCustomVerses
    : defaults.aiPastorCustomVerses,
  aiPulseSlots:
    Array.isArray(settings.aiPulseSlots) && settings.aiPulseSlots.length > 0
      ? settings.aiPulseSlots
      : defaults.aiPulseSlots,
  aiPulseNotifyDays:
    Array.isArray(settings.aiPulseNotifyDays) && settings.aiPulseNotifyDays.length > 0
      ? settings.aiPulseNotifyDays
      : defaults.aiPulseNotifyDays,
  aiPulseMaxNotificationsPerDay:
    typeof settings.aiPulseMaxNotificationsPerDay === "number" &&
    settings.aiPulseMaxNotificationsPerDay >= 0
      ? settings.aiPulseMaxNotificationsPerDay
      : defaults.aiPulseMaxNotificationsPerDay,
  aiPulseFirstOpenAt:
    settings.aiPulseFirstOpenAt && typeof settings.aiPulseFirstOpenAt === "object"
      ? settings.aiPulseFirstOpenAt
      : defaults.aiPulseFirstOpenAt,
  aiCostPerMillionTokens:
    typeof settings.aiCostPerMillionTokens === "number" && settings.aiCostPerMillionTokens >= 0
      ? settings.aiCostPerMillionTokens
      : defaults.aiCostPerMillionTokens,
  llmBridgePort: isValidLlmBridgePort(settings.llmBridgePort)
    ? settings.llmBridgePort
    : defaults.llmBridgePort,
  assistantPaused: settings.assistantPaused === true,
  assistantAutonomy: normalizeAutonomyOverrides(settings.assistantAutonomy),
  assistantAutonomyGrants: normalizeAutonomyGrants(settings.assistantAutonomyGrants),
  assistantAutonomyResets: normalizeAutonomyGrants(settings.assistantAutonomyResets),
  llmBridgeExcludedContextIds: uniqueIds(settings.llmBridgeExcludedContextIds),
  assistantHiddenFinanceAccountIds: uniqueIds(settings.assistantHiddenFinanceAccountIds),
  assistantLoopsEnabled: settings.assistantLoopsEnabled === true,
  assistantEveningTime: isClockTime(settings.assistantEveningTime)
    ? settings.assistantEveningTime
    : defaults.assistantEveningTime,
  assistantWeeklyTime: isClockTime(settings.assistantWeeklyTime)
    ? settings.assistantWeeklyTime
    : defaults.assistantWeeklyTime,
  wakeTimeTarget: isClockTime(settings.wakeTimeTarget) ? settings.wakeTimeTarget : "",
  repriseDoneOn:
    typeof settings.repriseDoneOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(settings.repriseDoneOn)
      ? settings.repriseDoneOn
      : "",
  runInTray: settings.runInTray === true,
  launchAtLogin: settings.launchAtLogin === true,
  multiDeviceSyncEnabled: settings.multiDeviceSyncEnabled === true,
  // Kept as stored so a future build that supports `work` finds it; sync refuses anything but
  // `personal` today. Anything that is not a profile at all is the default.
  syncProfile:
    settings.syncProfile === "personal" || settings.syncProfile === "work"
      ? settings.syncProfile
      : defaults.syncProfile,
  profileDecisionMadeAt:
    typeof settings.profileDecisionMadeAt === "string" ? settings.profileDecisionMadeAt : "",
  syncGtdFolderDir:
    typeof settings.syncGtdFolderDir === "string"
      ? settings.syncGtdFolderDir.trim()
      : defaults.syncGtdFolderDir,
  syncDeviceName:
    typeof settings.syncDeviceName === "string" && settings.syncDeviceName.trim().length > 0
      ? settings.syncDeviceName.trim().slice(0, SYNC_DEVICE_NAME_MAX_LENGTH)
      : defaults.syncDeviceName,
  healthMergePreferences: normalizeHealthMergePreferences(settings.healthMergePreferences),
  weightMilestones: normalizeWeightMilestones(settings.weightMilestones),
  timeAllocationTimeZone: isValidTimeZone(settings.timeAllocationTimeZone)
    ? settings.timeAllocationTimeZone
    : defaults.timeAllocationTimeZone,
  timeAllocationRecentDays: isDayCount(settings.timeAllocationRecentDays, MAX_RECENT_DAYS)
    ? settings.timeAllocationRecentDays
    : defaults.timeAllocationRecentDays,
  timeAllocationEvidenceRetentionDays: isDayCount(
    settings.timeAllocationEvidenceRetentionDays,
    MAX_EVIDENCE_RETENTION_DAYS,
  )
    ? settings.timeAllocationEvidenceRetentionDays
    : defaults.timeAllocationEvidenceRetentionDays,
  timeAllocationGitRepos: Array.isArray(settings.timeAllocationGitRepos)
    ? [
        ...new Set(
          settings.timeAllocationGitRepos
            .filter((path): path is string => typeof path === "string")
            .map((path) => path.trim())
            .filter(Boolean),
        ),
      ].slice(0, MAX_GIT_REPOS)
    : defaults.timeAllocationGitRepos,
  timeAllocationAiEnabled: settings.timeAllocationAiEnabled === true,
});

/** Only fields edited relative to the form's baseline are submitted. */
export const settingsDraftPatch = (
  draft: AppSettings,
  baseline: AppSettings,
  keys: readonly (keyof AppSettings)[],
): Partial<AppSettings> =>
  Object.fromEntries(
    keys
      .filter((key) => JSON.stringify(draft[key]) !== JSON.stringify(baseline[key]))
      .map((key) => [key, draft[key]]),
  );

/** Refresh runtime data without erasing an unsaved preference edit. */
export const rebaseSettingsDraft = (
  draft: AppSettings,
  baseline: AppSettings,
  current: AppSettings,
): AppSettings => ({
  ...current,
  ...settingsDraftPatch(draft, baseline, Object.keys(baseline) as (keyof AppSettings)[]),
});
