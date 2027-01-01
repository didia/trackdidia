import { isPickedFrom } from "../../domain/priorities";
import * as aiTrialsRows from "./sqlite/rows/aiTrials";
import * as weeklyCommitmentsRows from "./sqlite/rows/weeklyCommitments";
import * as midWeekDecisionsRows from "./sqlite/rows/midWeekDecisions";
import * as rescueTimeCacheRows from "./sqlite/rows/rescueTimeCache";
import * as dailyEntriesRows from "./sqlite/rows/dailyEntries";
import * as weeklyReviewsRows from "./sqlite/rows/weeklyReviews";
import * as monthlyReviewsRows from "./sqlite/rows/monthlyReviews";
import * as annualGoalsRows from "./sqlite/rows/annualGoals";
import * as weeklyObjectivesRows from "./sqlite/rows/weeklyObjectives";
import * as weeklyObjectiveResultsRows from "./sqlite/rows/weeklyObjectiveResults";
import * as contextsRows from "./sqlite/rows/contexts";
import * as projectsRows from "./sqlite/rows/projects";
import * as tasksRows from "./sqlite/rows/tasks";
import * as taskEventsRows from "./sqlite/rows/taskEvents";
import * as recurringTemplatesRows from "./sqlite/rows/recurringTemplates";
import * as pomodoroSessionsRows from "./sqlite/rows/pomodoroSessions";
import * as pomodoroSegmentsRows from "./sqlite/rows/pomodoroSegments";
import * as aiMessagesRows from "./sqlite/rows/aiMessages";
import * as aiProposalsRows from "./sqlite/rows/aiProposals";
import * as aiMemoriesRows from "./sqlite/rows/aiMemories";
import { AssistantSqliteStore } from "./assistant-sqlite-store";
import {
  type AssistantHost,
  answerQuestion,
  decideAction,
  finishRun,
  startRun,
  submitAction,
  sweepActions,
  undoAction,
  undoOrder,
} from "../assistant/journal";
import { createProjectDraft } from "../assistant/project-draft";
import type {
  AssistantAction,
  AssistantActionFilters,
  AssistantAnswer,
  AssistantClient,
  AssistantClientPatch,
  AssistantDecisionInput,
  AssistantEntityTable,
  AssistantOutcome,
  AssistantRun,
  AssistantRunFilters,
  AssistantRunKind,
  AssistantRunStatus,
  AssistantSubmitInput,
  AssistantUndoResult,
} from "../../domain/assistant/types";
import {
  applyDailyEntryPatch,
  applyMonthlyReviewPatch,
  applyWeeklyReviewPatch,
  type DailyEntryPatch,
  type MonthlyReviewPatch,
  type WeeklyReviewPatch,
  definedFields,
} from "../../domain/field-patch";
import { referencedTaskIds, selectExpiredProposalIds } from "../ai/proposals/expiry";
import {
  defaultAppSettings,
  normalizeAppSettings,
  type SettingsUpdater,
} from "../../domain/settings";
import {
  taskForAcceptEffect,
  type AcceptEffect,
  type AiProposalAcceptResult,
} from "../ai/proposals/accept-effect";
import { runSqliteTransaction, transactionDb, type TxContext } from "./transaction";
import { runMigrations } from "./migrations";
import { invoke } from "@tauri-apps/api/core";
import type {
  CalendarSyncDetachReason,
  CalendarSyncLink,
  CalendarSyncSettings,
} from "../../domain/calendar-sync";
import type {
  HealthConnection,
  HealthDailyRecord,
  HealthMergePreferences,
  HealthSource,
} from "../../domain/health";
import type {
  TimeAllocationRule,
  TimeAllocationRuleInput,
  TimeEntry,
  TimeEntryDraft,
} from "../../domain/time-allocation/types";
import { normalizeHealthDailyRecords, normalizeHealthMergePreferences } from "../../domain/health";
import {
  buildAnnualGoalSnapshots,
  cloneAnnualGoal,
  updateAnnualGoalEvaluation,
  createEmptyAnnualGoal,
} from "../../domain/annual-goals";
import { writtenWeekFields } from "../../domain/commitments";
import { createEmptyDailyEntry } from "../../domain/daily-entry";
import {
  buildMonthlyReviewSummary,
  cloneMonthlyReview,
  createEmptyMonthlyReview,
  getMonthKey,
  listWeekStartsForMonth,
} from "../../domain/monthly-review";
import type {
  AiMemory,
  AiMemoryFilters,
  AiMessage,
  AiProposal,
  AiSurface,
  AiProviderId,
  AiUsageTotals,
  AnnualGoal,
  AnnualGoalSnapshot,
  AppSettings,
  CatalogVerse,
  DailyEntry,
  GtdImportSummary,
  AiTrial,
  WeeklyCommitment,
  WeeklyCommitmentPatch,
  MidWeekDecisions,
  MidWeekDecisionsSaveInput,
  MonthlyReview,
  PomodoroSegment,
  PomodoroSession,
  Project,
  RecurringEditScope,
  RecurringTaskChanges,
  RecurringTaskTemplate,
  RescueTimeSnapshotCacheEntry,
  RescueTimeSnapshotCacheKind,
  Task,
  TaskContext,
  TaskEvent,
  TaskEventFilters,
  WeeklyObjective,
  WeeklyObjectiveResult,
  WeeklyReview,
} from "../../domain/types";
import { mergeObjectiveSecondsPayload } from "../../domain/rescuetime-goals";
import {
  cloneWeeklyObjective,
  createEmptyWeeklyObjective,
  objectiveAfterManualAchievement,
} from "../../domain/weekly-objectives";
import {
  buildWeekDates,
  buildWeeklyReviewSummary,
  cloneWeeklyReview,
  createEmptyWeeklyReview,
  listWeekDates,
  relocateDimancheNotesToNextWeek,
} from "../../domain/weekly-review";
import { t } from "../../i18n";
import { monthKeyToLocalRange } from "../ai/analytics/month-range";
import { buildAiUsageTotals } from "../ai/analytics/cost";
import {
  BackupDestinationError,
  backupDestinationOverlap,
  buildBackupFileName,
  isBackupDestinationConfigured,
  resolveBackupDir,
  toBackupDirError,
} from "../backup";
import { getTodayDate } from "../date";
import { formatUnknownError, logDebug } from "../debug";
import {
  buildCarryoverEvents,
  buildDailyTaskBreakdown,
  buildDailyTaskStats,
  buildLifecycleEvents,
  buildVoidEvents,
  createTaskFromInput,
  filterProjects,
  filterTasks,
  effectiveTaskEvents,
  freeDedupeKey,
  type ReconcileProjectsResult,
  type TaskWriteResult,
} from "../gtd/engine";
import {
  hasContext,
  hasScheduledDate,
  selectTasksForBucketNormalization,
} from "../gtd/bucket-normalization";
import { planGoogleRecurringCollapse } from "../gtd/google-recurring-collapse";
import { buildGoogleTasksImport } from "../gtd/google-tasks-import";
import { addCustomVerse } from "../pastor/custom-verse";
import {
  adjustPlannedFieldsForSave,
  assertPlannedProjectActive,
  assertPlannedTaskActionable,
  reconcileProjectPlannedTasks,
  swapPlannedOrder,
} from "../gtd/planned";
import { calendarOccurrenceKeyFor } from "../calendar/eligibility";
import { reconcileGtdDay, type ReconcileDayResult } from "../gtd/reconcile";
import {
  buildCalendarSyncCaptureLink,
  isCalendarSyncCaptureActive,
  promoteDueScheduledTasks as selectDueScheduledPromotions,
} from "../gtd/scheduled";
import { applyScheduleChange } from "../gtd/schedule";
import { decorateDailyEntries } from "./decorate-entries";
import { loadHealthDays, loadWeightTrend } from "./health-days";
import { cloneProject, cloneTask, createEntityId, nowIso } from "../gtd/shared";
import { addDays, toLocalDateString } from "../date";
import {
  buildPomodoroSessionDetails,
  buildPomodoroState,
  buildPomodoroTaskSummaries,
  computeDailyPomodoroStats,
  getPomodoroRunningBreakSessionIdsToAutoCompleteWhenReset,
  pauseSession,
  requirePomodoroSession,
  resumeSession,
  startSession,
  stopSession,
  switchSessionTask,
} from "../pomodoro/engine";
import {
  applySeriesChangesToTemplate,
  buildRecurringPreviewOccurrences,
  cancelActiveTaskForTemplate,
  cloneRecurringTemplate,
  createRecurringTemplate,
  filterRecurringTemplates,
  mergeOccurrenceEdit,
  planDueRecurrenceGeneration,
  planRecurrencePreparation,
  planTemplateUpdateOnTaskClose,
  recurrenceGenerationHorizon,
  syncActiveTaskWithTemplate,
  syncTemplateStatusChange,
} from "../recurring/engine";
import { buildDailyRelationshipDrawPlan } from "../relationship-draws";
import { CalendarSyncSqliteStore } from "./calendar-sync-sqlite-store";
import { HealthSqliteStore } from "./health-sqlite-store";
import { TimeAllocationSqliteStore } from "./time-allocation-sqlite-store";
import { applyChangeSet, prepareApply, type SyncSettingsAccess } from "../sync/apply-bundle";
import {
  type SyncBackfillContinueOptions,
  type SyncBackfillOptions,
  type SyncBackfillOutcome,
  type SyncCaptureEnableResult,
  isBackfillComplete,
  progressOf,
  readBackfillRow,
  resolveBackfillLimits,
} from "../sync/backfill-state";
import {
  assertBackfillComplete,
  runBackfillChunk,
  startOrResumeBackfill,
} from "../sync/backfill-run";
import { disableSyncCapture, ensureSyncCapture, installSyncCapture } from "../sync/capture-install";
import { seedClocks, stampDirtyEntities } from "../sync/capture-stamp";
import { entityIdOf } from "../sync/entity-id";
import type { SyncApplyOptions, SyncApplyResult, SyncChangeSet } from "../sync/change-set";
import type { SyncConflict, SyncConflictResolution } from "../sync/conflicts";
import { resolveConflict } from "../sync/conflict-resolution";
import { getDeviceId } from "../sync/device-id";
import {
  bumpChangeCounterSql,
  DOMAIN_COUNTER_SELECT,
  domainCountersFromRow,
} from "../sync/domain-counters";
import { SyncApplyError } from "../sync/errors";
import { readChangeSet } from "../sync/list-changes";
import { isVerifiedEmptyDatabase, type ProfileDataInspection } from "../sync/profile-data";
import { type InspectProfileDataOptions, inspectProfileData } from "../sync/profile-data-sql";
import { assertChangeSetAllowedForProfile, readStoredProfile } from "../sync/profile-guard";
import { publishDomainOfEntityType, SYNC_DOMAINS, type SyncDomain } from "../sync/registry";
import { domainsReadable } from "../sync/profile";
import {
  assertValidDeviceId,
  buildSupportedSyncStatus,
  mergeAppliedShas,
  isValidDeviceId,
  nextPublishCounter,
  normalizeDeviceName,
  normalizePeerApplied,
  type SyncIdentityResult,
  type SyncIdentityRow,
  type SyncPeerAppliedInput,
  type SyncPeerRow,
  type SyncPublishCounters,
  type SyncPublishMark,
  type SyncSnapshot,
  type SyncStatus,
  toCounter,
} from "../sync/status";
import { DbSerialQueue } from "./db-serial-queue";
import { FinanceSqliteStore } from "./finance-sqlite-store";
import type { Database as SqliteDatabase } from "./sqlite-db";
import type {
  AppRepository,
  BackupOptions,
  BackupResult,
  NativeStoragePaths,
  PomodoroStartOptions,
  StorageInfo,
} from "./repository";

/** Thin wrapper around the Rust `db_connect` / `db_execute` / `db_select` commands. */
class Database implements SqliteDatabase {
  private constructor(readonly _path: string) {}

  static async load(path: string): Promise<Database> {
    await invoke<void>("db_connect", { db: path });
    return new Database(path);
  }

  async execute(
    query: string,
    bindValues: unknown[] = [],
  ): Promise<{ rowsAffected: number; lastInsertId?: number }> {
    const [rowsAffected, lastInsertId] = await invoke<[number, number]>("db_execute", {
      query,
      values: bindValues,
    });
    return { rowsAffected, lastInsertId };
  }

  async select<T>(query: string, bindValues: unknown[] = []): Promise<T> {
    return invoke<T>("db_select", { query, values: bindValues });
  }
}

interface SettingsRow {
  value: string;
}

export class TauriSqliteRepository implements AppRepository {
  private dbPromise: Promise<SqliteDatabase> | null = null;
  private financeStore: FinanceSqliteStore | null = null;
  private readonly writeQueue = new DbSerialQueue();
  private calendarSyncStore: CalendarSyncSqliteStore | null = null;
  private healthStore: HealthSqliteStore | null = null;
  private timeAllocationStore: TimeAllocationSqliteStore | null = null;
  /**
   * Whether multi-device change capture is installed on this database. Loaded in `initialize()`
   * and flipped by `enableSyncCapture`. While false, no write path runs any sync query.
   */
  private captureEnabled = false;

  /**
   * `openDb` defaults to the real Tauri-backed `Database.load`; tests inject an in-memory
   * adapter instead (see `repository.contract.ts` and `tauri-sqlite-repository.test.ts`).
   * Production behavior is unchanged: only the default argument is new.
   */
  constructor(
    private readonly connectionString = "sqlite:trackdidia.db",
    private readonly openDb: (path: string) => Promise<SqliteDatabase> = Database.load,
    /**
     * Wall clock (epoch ms) behind every multi-device sync clock issued by this repository.
     * Production always uses the default; the two-device test harness gives each simulated laptop
     * its own controllable clock.
     */
    private readonly now: () => number = Date.now,
    /**
     * This installation's device id from the native device-id file (never from the database,
     * which can be a copy of another laptop's). Backup names and retention use it while sync is
     * enabled. Tests inject a fake.
     */
    private readonly readNativeDeviceId: () => Promise<string> = getDeviceId,
  ) {}

  private getCalendarSyncStore(): CalendarSyncSqliteStore {
    if (!this.calendarSyncStore) {
      this.calendarSyncStore = new CalendarSyncSqliteStore(() => this.getDb());
    }
    return this.calendarSyncStore;
  }

  private getTimeAllocationStore(): TimeAllocationSqliteStore {
    if (!this.timeAllocationStore) {
      this.timeAllocationStore = new TimeAllocationSqliteStore(() => this.getDb());
    }
    return this.timeAllocationStore;
  }

  private getHealthStore(): HealthSqliteStore {
    if (!this.healthStore) {
      this.healthStore = new HealthSqliteStore(() => this.getDb());
    }
    return this.healthStore;
  }

  private getFinanceStore(): FinanceSqliteStore {
    if (!this.financeStore) {
      this.financeStore = new FinanceSqliteStore(() => this.getDb());
    }
    return this.financeStore;
  }

  /**
   * The writer slot. With capture off this is exactly `writeQueue.run(operation)`.
   *
   * With capture on, a write that did not go through `writeTransaction` (the finance store runs its
   * own `BEGIN IMMEDIATE`/`COMMIT`, many other writers are single autocommit statements) has left
   * `sync_dirty` marks behind, because the triggers fire wherever the write happens. They are
   * stamped here, still inside the writer slot, in a transaction of their own. The marks are
   * durable, so a failure or a crash in between only delays the stamp to the next write or to the
   * self-healing scan; it never loses a change.
   */
  private writeExclusive<T>(operation: () => Promise<T>): Promise<T> {
    return this.writeQueue.run(async () => {
      if (!this.captureEnabled) {
        return operation();
      }
      let result: T;
      try {
        result = await operation();
      } catch (error) {
        await this.flushCaptureMarks();
        throw error;
      }
      await this.flushCaptureMarks();
      return result;
    });
  }

  /**
   * Every write transaction of the repository commits here. With capture on, the stamper runs
   * inside the transaction right before COMMIT; an error from it rolls the whole write back.
   */
  private writeTransaction<T>(work: (tx: TxContext) => Promise<T>): Promise<T> {
    return this.writeQueue.run(async () => {
      const db = await this.getDb();
      return runSqliteTransaction(
        db,
        work,
        (rollbackError) => {
          logDebug("error", "storage.sqlite", "Echec ROLLBACK (ignore)", rollbackError);
        },
        this.captureEnabled ? this.stampCaptureMarks : undefined,
      );
    });
  }

  private readonly stampCaptureMarks = async (db: SqliteDatabase): Promise<void> => {
    await stampDirtyEntities(db, this.now());
  };

  /**
   * Stamps marks left by writes that bypassed `writeTransaction`. Must be called inside the writer
   * slot. Never throws: the write it follows is already committed.
   */
  private async flushCaptureMarks(): Promise<void> {
    try {
      const db = await this.getDb();
      const pending = await db.select<{ present: number }[]>(
        "SELECT 1 AS present FROM sync_dirty LIMIT 1",
      );
      if (pending.length === 0) {
        return;
      }
      await runSqliteTransaction(
        db,
        async () => undefined,
        (rollbackError) => {
          logDebug("error", "storage.sqlite", "Echec ROLLBACK (ignore)", rollbackError);
        },
        this.stampCaptureMarks,
      );
    } catch (error) {
      logDebug("error", "storage.sqlite", "Sync capture flush failed; marks stay pending", error);
    }
  }

  async initialize(): Promise<void> {
    logDebug("info", "storage.sqlite", "Initialisation SQLite", this.connectionString);

    try {
      const db = await this.getDb();

      const journalModeRows =
        await db.select<{ journal_mode: string }[]>("PRAGMA journal_mode=WAL");
      logDebug(
        "info",
        "storage.sqlite",
        "Mode journal SQLite",
        journalModeRows[0]?.journal_mode ?? "inconnu",
      );
      await db.execute("PRAGMA busy_timeout = 5000");

      await runMigrations(db, (migration) => {
        logDebug("info", "storage.sqlite", `Execution migration ${migration.id}`, migration.name);
      });

      const existingSettings = await db.select<SettingsRow[]>(
        "SELECT value FROM app_settings WHERE id = 1",
      );
      if (existingSettings.length === 0) {
        await db.execute("INSERT OR IGNORE INTO app_settings (id, value) VALUES (1, $1)", [
          JSON.stringify(defaultAppSettings()),
        ]);
      }

      await this.loadSyncCaptureState(db);

      logDebug("info", "storage.sqlite", "SQLite pret");
    } catch (error) {
      logDebug("error", "storage.sqlite", "Echec initialisation SQLite", error);
      throw new Error(`SQLite init failed: ${formatUnknownError(error)}`);
    }
  }

  /**
   * Reads whether change capture was enabled earlier and, if so, makes sure the installed triggers
   * still match the registry and the migrated schema (a migration that rebuilds a table drops its
   * triggers). A database that never enabled capture costs one query here and nothing afterwards.
   */
  private async loadSyncCaptureState(db: SqliteDatabase): Promise<void> {
    const state = await db.select<{ id: number }[]>(
      "SELECT id FROM sync_capture_state WHERE id = 1",
    );
    this.captureEnabled = state.length > 0;
    if (!this.captureEnabled) {
      return;
    }
    try {
      await this.writeTransaction(async (tx) => {
        await ensureSyncCapture(transactionDb(tx));
      });
    } catch (error) {
      // Keep starting: marks keep accumulating and the next enable / scan reconciles them.
      logDebug("error", "storage.sqlite", "Sync capture trigger check failed", error);
    }
  }

  async relocateDimancheNotesOnce(): Promise<void> {
    await this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);

      const settings = await this.getSettings();
      if (settings.dimancheNotesRelocatedAt) {
        return;
      }

      const rows = await db.select<weeklyReviewsRows.WeeklyReviewRow[]>(
        `SELECT ${weeklyReviewsRows.COLUMNS} FROM weekly_reviews`,
      );
      const changed = relocateDimancheNotesToNextWeek(
        rows.map((row) => weeklyReviewsRows.fromRow(row)),
      );

      for (const review of changed) {
        await this.saveWeeklyReviewInternal(tx, review);
      }
      await this.writeSettingsRow(db, {
        ...settings,
        dimancheNotesRelocatedAt: new Date().toISOString(),
      });
    });
  }

  async getDailyEntry(date: string): Promise<DailyEntry | null> {
    const db = await this.getDb();
    const rows = await db.select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries
      WHERE date = $1`,
      [date],
    );

    return rows[0] ? (await this.decorateEntries([dailyEntriesRows.fromRow(rows[0])]))[0] : null;
  }

  async saveDailyEntry(entry: DailyEntry): Promise<void> {
    return this.writeTransaction((tx) => this.saveDailyEntryInternal(tx, entry));
  }
  async patchDailyEntry(date: string, patch: DailyEntryPatch): Promise<DailyEntry> {
    return this.writeTransaction((tx) => this.patchDailyEntryInternal(tx, date, patch));
  }

  private async patchDailyEntryInternal(
    tx: TxContext,
    date: string,
    patch: DailyEntryPatch,
  ): Promise<DailyEntry> {
    const rows = await transactionDb(tx).select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries WHERE date = $1`,
      [date],
    );
    const current = rows[0] ? dailyEntriesRows.fromRow(rows[0]) : createEmptyDailyEntry(date);
    const next = applyDailyEntryPatch(current, patch);
    await this.saveDailyEntryInternal(tx, next);
    return next;
  }

  private async saveDailyEntryInternal(tx: TxContext, entry: DailyEntry): Promise<void> {
    const db = transactionDb(tx);
    const stored = await db.select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries WHERE date = $1`,
      [entry.date],
    );

    await db.execute(
      `INSERT INTO daily_entries (${dailyEntriesRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT(date) DO UPDATE SET
        status = excluded.status,
        metrics_json = excluded.metrics_json,
        principles_json = excluded.principles_json,
        morning_intention = excluded.morning_intention,
        night_reflection = excluded.night_reflection,
        tomorrow_focus = excluded.tomorrow_focus,
        updated_at = excluded.updated_at,
        principle_details_json = excluded.principle_details_json`,
      dailyEntriesRows.toParams(entry, stored[0]),
    );
  }

  async listDailyEntries(limit = 30): Promise<DailyEntry[]> {
    const db = await this.getDb();
    const rows = await db.select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries
      ORDER BY date DESC
      LIMIT $1`,
      [limit],
    );

    return this.decorateEntries(rows.map((row) => dailyEntriesRows.fromRow(row)));
  }

  async listDailyEntriesOnOrBefore(endDate: string, limit = 180): Promise<DailyEntry[]> {
    const db = await this.getDb();
    const rows = await db.select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries
      WHERE date <= $1
      ORDER BY date DESC
      LIMIT $2`,
      [endDate, limit],
    );

    return this.decorateEntries(rows.map((row) => dailyEntriesRows.fromRow(row)));
  }

  async listDailyEntriesInRange(startDate: string, endDate: string): Promise<DailyEntry[]> {
    const db = await this.getDb();
    const rows = await db.select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries
      WHERE date >= $1 AND date <= $2
      ORDER BY date DESC`,
      [startDate, endDate],
    );

    return this.decorateEntries(rows.map((row) => dailyEntriesRows.fromRow(row)));
  }

  async listDailyEntryViews(dates: string[]): Promise<DailyEntry[]> {
    if (dates.length === 0) return [];
    const db = await this.getDb();
    const rows = await db.select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries
      WHERE date >= $1 AND date <= $2`,
      [[...dates].sort()[0], [...dates].sort().at(-1)],
    );
    const stored = new Map(rows.map((row) => [row.date, dailyEntriesRows.fromRow(row)]));
    return this.decorateEntries(
      dates.map((date) => stored.get(date) ?? createEmptyDailyEntry(date)),
    );
  }

  async getWeeklyReview(weekStartDate: string): Promise<WeeklyReview | null> {
    const db = await this.getDb();
    const normalized = buildWeekDates(weekStartDate);
    const rows = await db.select<weeklyReviewsRows.WeeklyReviewRow[]>(
      `SELECT ${weeklyReviewsRows.COLUMNS} FROM weekly_reviews
      WHERE week_start_date = $1`,
      [normalized],
    );

    return rows[0] ? weeklyReviewsRows.fromRow(rows[0]) : null;
  }

  async saveWeeklyReview(review: WeeklyReview): Promise<void> {
    return this.writeTransaction(async (tx) => {
      return this.saveWeeklyReviewInternal(tx, review);
    });
  }

  /**
   * Transaction-scoped weekly review upsert. Callers must already hold an open writer slot
   * (via `writeTransaction`) and must not re-enter the writer from here.
   */
  private async saveWeeklyReviewInternal(tx: TxContext, review: WeeklyReview): Promise<void> {
    const db = transactionDb(tx);

    const normalized = buildWeekDates(review.weekStartDate);
    const nextReview = {
      ...cloneWeeklyReview(review),
      weekStartDate: normalized,
      weekEndDate: addDays(normalized, 6),
    };

    await db.execute(
      `INSERT INTO weekly_reviews (${weeklyReviewsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT(week_start_date) DO UPDATE SET
      week_end_date = excluded.week_end_date,
      status = excluded.status,
      notes_json = excluded.notes_json,
      ritual_checklist_json = excluded.ritual_checklist_json,
      updated_at = excluded.updated_at`,
      weeklyReviewsRows.toParams(nextReview),
    );
  }

  async patchWeeklyReview(weekStartDate: string, patch: WeeklyReviewPatch): Promise<WeeklyReview> {
    return this.writeTransaction((tx) => this.patchWeeklyReviewInternal(tx, weekStartDate, patch));
  }

  private async patchWeeklyReviewInternal(
    tx: TxContext,
    weekStartDate: string,
    patch: WeeklyReviewPatch,
  ): Promise<WeeklyReview> {
    const normalized = buildWeekDates(weekStartDate);
    const rows = await transactionDb(tx).select<weeklyReviewsRows.WeeklyReviewRow[]>(
      `SELECT ${weeklyReviewsRows.COLUMNS} FROM weekly_reviews WHERE week_start_date = $1`,
      [normalized],
    );
    const current = rows[0]
      ? weeklyReviewsRows.fromRow(rows[0])
      : createEmptyWeeklyReview(normalized);
    const next = applyWeeklyReviewPatch(current, patch);
    await this.saveWeeklyReviewInternal(tx, next);
    return next;
  }

  async listWeeklyReviews(limit = 12): Promise<WeeklyReview[]> {
    const db = await this.getDb();
    const rows = await db.select<weeklyReviewsRows.WeeklyReviewRow[]>(
      `SELECT ${weeklyReviewsRows.COLUMNS} FROM weekly_reviews
      ORDER BY week_start_date DESC
      LIMIT $1`,
      [limit],
    );

    return rows.map((row) => weeklyReviewsRows.fromRow(row));
  }

  async listWeeklyReviewsOverlapping(startDate: string, endDate: string): Promise<WeeklyReview[]> {
    const db = await this.getDb();
    const rows = await db.select<weeklyReviewsRows.WeeklyReviewRow[]>(
      `SELECT ${weeklyReviewsRows.COLUMNS} FROM weekly_reviews
      WHERE week_start_date <= $2 AND week_end_date >= $1
      ORDER BY week_start_date DESC`,
      [startDate, endDate],
    );

    return rows.map((row) => weeklyReviewsRows.fromRow(row));
  }

  async getMonthlyReview(monthKey: string): Promise<MonthlyReview | null> {
    const db = await this.getDb();
    const normalized = getMonthKey(`${monthKey}-01`);
    const rows = await db.select<monthlyReviewsRows.MonthlyReviewRow[]>(
      `SELECT ${monthlyReviewsRows.COLUMNS} FROM monthly_reviews
      WHERE month_key = $1`,
      [normalized],
    );

    return rows[0] ? monthlyReviewsRows.fromRow(rows[0]) : null;
  }

  async saveMonthlyReview(review: MonthlyReview): Promise<void> {
    return this.writeTransaction(async (tx) => {
      return this.saveMonthlyReviewInternal(tx, review);
    });
  }

  /**
   * Transaction-scoped monthly review upsert. Callers must already hold an open writer slot
   * (via `writeTransaction`) and must not re-enter the writer from here.
   */
  private async saveMonthlyReviewInternal(tx: TxContext, review: MonthlyReview): Promise<void> {
    const db = transactionDb(tx);

    const normalized = getMonthKey(`${review.monthKey}-01`);
    const nextReview = {
      ...cloneMonthlyReview(review),
      monthKey: normalized,
    };

    await db.execute(
      `INSERT INTO monthly_reviews (${monthlyReviewsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT(month_key) DO UPDATE SET
      month_start_date = excluded.month_start_date,
      month_end_date = excluded.month_end_date,
      status = excluded.status,
      notes_json = excluded.notes_json,
      ritual_checklist_json = excluded.ritual_checklist_json,
      updated_at = excluded.updated_at`,
      monthlyReviewsRows.toParams(nextReview),
    );
  }

  async patchMonthlyReview(monthKey: string, patch: MonthlyReviewPatch): Promise<MonthlyReview> {
    return this.writeTransaction((tx) => this.patchMonthlyReviewInternal(tx, monthKey, patch));
  }

  private async patchMonthlyReviewInternal(
    tx: TxContext,
    monthKey: string,
    patch: MonthlyReviewPatch,
  ): Promise<MonthlyReview> {
    const normalized = getMonthKey(`${monthKey}-01`);
    const rows = await transactionDb(tx).select<monthlyReviewsRows.MonthlyReviewRow[]>(
      `SELECT ${monthlyReviewsRows.COLUMNS} FROM monthly_reviews WHERE month_key = $1`,
      [normalized],
    );
    const current = rows[0]
      ? monthlyReviewsRows.fromRow(rows[0])
      : createEmptyMonthlyReview(normalized);
    const next = applyMonthlyReviewPatch(current, patch);
    await this.saveMonthlyReviewInternal(tx, next);
    return next;
  }

  async listMonthlyReviews(limit = 12): Promise<MonthlyReview[]> {
    const db = await this.getDb();
    const rows = await db.select<monthlyReviewsRows.MonthlyReviewRow[]>(
      `SELECT ${monthlyReviewsRows.COLUMNS} FROM monthly_reviews
      ORDER BY month_key DESC
      LIMIT $1`,
      [limit],
    );

    return rows.map((row) => monthlyReviewsRows.fromRow(row));
  }

  async listMonthlyReviewsOverlapping(
    startDate: string,
    endDate: string,
  ): Promise<MonthlyReview[]> {
    const db = await this.getDb();
    const rows = await db.select<monthlyReviewsRows.MonthlyReviewRow[]>(
      `SELECT ${monthlyReviewsRows.COLUMNS} FROM monthly_reviews
      WHERE month_start_date <= $2 AND month_end_date >= $1
      ORDER BY month_key DESC`,
      [startDate, endDate],
    );

    return rows.map((row) => monthlyReviewsRows.fromRow(row));
  }

  async computeMonthlyReviewSummary(monthKey: string) {
    const normalized = getMonthKey(`${monthKey}-01`);
    const entries = (await this.listDailyEntries(5000))
      .filter((entry) => getMonthKey(entry.date) === normalized)
      .sort((left, right) => left.date.localeCompare(right.date));
    const weekStarts = listWeekStartsForMonth(normalized);
    const weeklySummaries = await Promise.all(
      weekStarts.map((weekStartDate) => this.computeWeeklyReviewSummary(weekStartDate)),
    );
    const weeklyReviews = (
      await Promise.all(weekStarts.map((weekStartDate) => this.getWeeklyReview(weekStartDate)))
    ).filter((review): review is WeeklyReview => Boolean(review));

    return buildMonthlyReviewSummary(normalized, entries, weeklyReviews, weeklySummaries);
  }

  async listAnnualGoals(): Promise<AnnualGoal[]> {
    const db = await this.getDb();
    const rows = await db.select<annualGoalsRows.AnnualGoalRow[]>(
      `SELECT ${annualGoalsRows.COLUMNS} FROM annual_goals
      ORDER BY title ASC`,
    );

    return rows.map((row) => annualGoalsRows.fromRow(row));
  }

  async saveAnnualGoal(goal: AnnualGoal): Promise<AnnualGoal> {
    return this.writeTransaction((tx) => this.saveAnnualGoalInternal(tx, goal));
  }

  async createAnnualGoalIfAbsent(goal: AnnualGoal): Promise<boolean> {
    return this.writeTransaction(async (tx) => {
      const rows = await transactionDb(tx).select<{ id: string }[]>(
        "SELECT id FROM annual_goals WHERE id = $1",
        [goal.id],
      );
      if (rows.length > 0) return false;
      await this.seed(tx, "annual_goals", [goal.id], () => this.saveAnnualGoalInternal(tx, goal));
      return true;
    });
  }
  /**
   * Writes a row a file seeds. With capture on, its clocks are aged (`seedClocks`) unless this
   * laptop knew the row before, so importing a file again never undoes an edit or a delete.
   */
  private async seed(
    tx: TxContext,
    table: string,
    key: string[],
    insert: () => Promise<unknown>,
  ): Promise<void> {
    const db = transactionDb(tx);
    if (!this.captureEnabled) {
      await insert();
      return;
    }
    const entityId = entityIdOf(table, key);
    const known = await db.select<{ present: number }[]>(
      "SELECT 1 AS present FROM sync_entity_meta WHERE entity_type = $1 AND entity_id = $2",
      [table, entityId],
    );
    await insert();
    if (known.length > 0) return;
    await stampDirtyEntities(db, this.now());
    await seedClocks(db, table, entityId);
  }

  private async saveAnnualGoalInternal(tx: TxContext, goal: AnnualGoal): Promise<AnnualGoal> {
    const db = transactionDb(tx);
    const timestamp = nowIso();
    const nextGoal = createEmptyAnnualGoal({
      ...cloneAnnualGoal(goal),
      id: goal.id || createEntityId("annual-goal"),
      title: goal.title.trim(),
      description: goal.description.trim(),
      unit: goal.unit.trim(),
      createdAt: goal.createdAt || timestamp,
      updatedAt: timestamp,
    });

    await db.execute(
      `INSERT INTO annual_goals (${annualGoalsRows.COLUMNS}) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
        $20, $21
      )
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        dimension = excluded.dimension,
        description = excluded.description,
        target_value = excluded.target_value,
        unit = excluded.unit,
        source_id = excluded.source_id,
        manual_current_value = excluded.manual_current_value,
        evaluations_json = excluded.evaluations_json,
        measurement_type = excluded.measurement_type,
        status = excluded.status,
        deadline = excluded.deadline,
        starting_value = excluded.starting_value,
        direction = excluded.direction,
        cadence_target = excluded.cadence_target,
        cadence_period = excluded.cadence_period,
        principle_key = excluded.principle_key,
        progress_log_json = excluded.progress_log_json,
        milestones_json = excluded.milestones_json,
        updated_at = excluded.updated_at`,
      annualGoalsRows.toParams(nextGoal),
    );

    return cloneAnnualGoal(nextGoal);
  }

  async deleteAnnualGoal(goalId: string): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await db.execute("DELETE FROM annual_goals WHERE id = $1", [goalId]);
    });
  }

  async computeAnnualGoalSnapshots(
    year: number,
    asOfDate: string = getTodayDate(),
  ): Promise<AnnualGoalSnapshot[]> {
    const goals = await this.listAnnualGoals();
    const entries = (await this.listDailyEntries(5000)).filter((entry) =>
      entry.date.startsWith(`${year}-`),
    );
    const weekStarts = [...new Set(entries.map((entry) => buildWeekDates(entry.date)))].sort();
    const weeklySummaries = await Promise.all(
      weekStarts.map((weekStartDate) => this.computeWeeklyReviewSummary(weekStartDate)),
    );
    const weightTrend = goals.some((goal) => goal.sourceId === "health_weight_trend")
      ? await loadWeightTrend(this, asOfDate)
      : [];
    return buildAnnualGoalSnapshots(goals, year, entries, weeklySummaries, asOfDate, weightTrend);
  }

  async computeWeeklyReviewSummary(weekStartDate: string) {
    const normalized = buildWeekDates(weekStartDate);
    const weekDates = listWeekDates(normalized);
    const db = await this.getDb();
    const rows = await db.select<dailyEntriesRows.DailyEntryRow[]>(
      `SELECT ${dailyEntriesRows.COLUMNS} FROM daily_entries
      WHERE date >= $1 AND date <= $2`,
      [weekDates[0], weekDates[weekDates.length - 1]],
    );
    const byDate = new Map(rows.map((row) => [row.date, dailyEntriesRows.fromRow(row)] as const));
    const entries = await this.decorateEntries(
      weekDates.map((date) => byDate.get(date) ?? createEmptyDailyEntry(date)),
    );

    return buildWeeklyReviewSummary(normalized, entries);
  }

  async listWeeklyObjectives(): Promise<WeeklyObjective[]> {
    const db = await this.getDb();
    const rows = await db.select<weeklyObjectivesRows.WeeklyObjectiveRow[]>(
      `SELECT ${weeklyObjectivesRows.COLUMNS}
      FROM weekly_objectives
      ORDER BY sort_order ASC, title ASC`,
    );

    return rows.map((row) => weeklyObjectivesRows.fromRow(row));
  }

  async saveWeeklyObjective(objective: WeeklyObjective): Promise<WeeklyObjective> {
    return this.writeTransaction(async (tx) => {
      return this.saveWeeklyObjectiveInternal(tx, objective);
    });
  }

  /**
   * Transaction-scoped weekly objective upsert. Callers must already hold an open writer slot
   * (via `writeTransaction`) and must not re-enter the writer from here.
   */
  private async saveWeeklyObjectiveInternal(
    tx: TxContext,
    objective: WeeklyObjective,
  ): Promise<WeeklyObjective> {
    const db = transactionDb(tx);

    const timestamp = nowIso();
    const nextObjective = createEmptyWeeklyObjective({
      ...cloneWeeklyObjective(objective),
      id: objective.id || createEntityId("weekly-objective"),
      title: objective.title.trim(),
      createdAt: objective.createdAt || timestamp,
      updatedAt: timestamp,
    });

    await db.execute(
      `INSERT INTO weekly_objectives (${weeklyObjectivesRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      kind = excluded.kind,
      target_hours = excluded.target_hours,
      rescuetime_kind = excluded.rescuetime_kind,
      rescuetime_thing = excluded.rescuetime_thing,
      sort_order = excluded.sort_order,
      starts_on_week_start_date = excluded.starts_on_week_start_date,
      ends_on_week_start_date = excluded.ends_on_week_start_date,
      updated_at = excluded.updated_at`,
      weeklyObjectivesRows.toParams(nextObjective),
    );

    return cloneWeeklyObjective(nextObjective);
  }

  async deleteWeeklyObjective(objectiveId: string): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await db.execute("DELETE FROM weekly_objective_results WHERE objective_id = $1", [
        objectiveId,
      ]);
      await db.execute("DELETE FROM weekly_objectives WHERE id = $1", [objectiveId]);
    });
  }

  async getWeeklyObjectiveResults(weekStartDate: string): Promise<WeeklyObjectiveResult[]> {
    const db = await this.getDb();
    const normalized = buildWeekDates(weekStartDate);
    const rows = await db.select<weeklyObjectiveResultsRows.WeeklyObjectiveResultRow[]>(
      `SELECT ${weeklyObjectiveResultsRows.COLUMNS} FROM weekly_objective_results
       WHERE week_start_date = $1`,
      [normalized],
    );

    return rows.map((row) => weeklyObjectiveResultsRows.fromRow(row));
  }

  async getMidWeekDecisions(weekStartDate: string): Promise<MidWeekDecisions | null> {
    const db = await this.getDb();
    const rows = await db.select<midWeekDecisionsRows.MidWeekDecisionsRow[]>(
      `SELECT ${midWeekDecisionsRows.COLUMNS} FROM mid_week_decisions WHERE week_start_date = $1`,
      [buildWeekDates(weekStartDate)],
    );
    const row = rows[0];
    return row ? midWeekDecisionsRows.fromRow(row) : null;
  }

  async saveMidWeekDecisions(input: MidWeekDecisionsSaveInput): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await db.execute(
        `INSERT INTO mid_week_decisions
           (${midWeekDecisionsRows.COLUMNS})
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT(week_start_date) DO UPDATE SET
           decisions = excluded.decisions,
           decided_on_date = excluded.decided_on_date,
           updated_at = excluded.updated_at,
           lagging_snapshot_json = COALESCE(
             excluded.lagging_snapshot_json,
             mid_week_decisions.lagging_snapshot_json
           )`,
        midWeekDecisionsRows.toParams(input),
      );
    });
  }

  async listWeeklyCommitments(weekStartDate: string): Promise<WeeklyCommitment[]> {
    const db = await this.getDb();
    const rows = await db.select<weeklyCommitmentsRows.WeeklyCommitmentRow[]>(
      `SELECT ${weeklyCommitmentsRows.COLUMNS} FROM weekly_commitments
      WHERE week_start_date = $1 ORDER BY line_id`,
      [buildWeekDates(weekStartDate)],
    );
    return rows.map(weeklyCommitmentsRows.fromRow);
  }

  async patchWeeklyCommitment(
    weekStartDate: string,
    lineId: string,
    patch: WeeklyCommitmentPatch,
  ): Promise<WeeklyCommitment> {
    const week = buildWeekDates(weekStartDate);
    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);
      const find = () =>
        db.select<weeklyCommitmentsRows.WeeklyCommitmentRow[]>(
          `SELECT ${weeklyCommitmentsRows.COLUMNS} FROM weekly_commitments
          WHERE week_start_date = $1 AND line_id = $2`,
          [week, lineId],
        );
      // Laid over what is stored, so what another writer wrote stays.
      const fields = {
        ...weeklyCommitmentsRows.fieldsOf((await find())[0]),
        ...definedFields(patch),
      };
      await db.execute(
        `INSERT INTO weekly_commitments (${weeklyCommitmentsRows.COLUMNS})
         VALUES ($1, $2, $3, $4)
         ON CONFLICT(week_start_date, line_id) DO UPDATE SET
           fields_json = excluded.fields_json,
           updated_at = excluded.updated_at`,
        weeklyCommitmentsRows.toParams(week, lineId, fields, nowIso()),
      );
      return weeklyCommitmentsRows.fromRow((await find())[0]);
    });
  }

  async createWeeklyCommitmentIfAbsent(row: WeeklyCommitment): Promise<boolean> {
    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);
      const existing = await db.select<{ present: number }[]>(
        "SELECT 1 AS present FROM weekly_commitments WHERE week_start_date = $1 AND line_id = $2",
        [row.weekStartDate, row.lineId],
      );
      if (existing.length > 0) return false;
      await this.seed(tx, "weekly_commitments", [row.weekStartDate, row.lineId], () =>
        db.execute(
          `INSERT INTO weekly_commitments (${weeklyCommitmentsRows.COLUMNS})
           VALUES ($1, $2, $3, $4)`,
          weeklyCommitmentsRows.toParams(
            row.weekStartDate,
            row.lineId,
            writtenWeekFields(row),
            nowIso(),
          ),
        ),
      );
      return true;
    });
  }

  async listAiTrials(fromWeek: string, toWeek: string): Promise<AiTrial[]> {
    const db = await this.getDb();
    const rows = await db.select<aiTrialsRows.AiTrialRow[]>(
      `SELECT ${aiTrialsRows.COLUMNS} FROM ai_trials
      WHERE week_start_date >= $1 AND week_start_date <= $2 ORDER BY created_at, id`,
      [buildWeekDates(fromWeek), buildWeekDates(toWeek)],
    );
    return rows.map(aiTrialsRows.fromRow);
  }

  async saveAiTrial(trial: AiTrial): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await db.execute(
        `INSERT INTO ai_trials (${aiTrialsRows.COLUMNS})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT(id) DO UPDATE SET
           category = excluded.category,
           estimated_minutes = excluded.estimated_minutes,
           hands_on_minutes = excluded.hands_on_minutes,
           interruptions = excluded.interruptions,
           elapsed_minutes = excluded.elapsed_minutes,
           passed_review = excluded.passed_review,
           updated_at = excluded.updated_at`,
        aiTrialsRows.toParams({ ...trial, updatedAt: nowIso() }),
      );
    });
  }

  async deleteAiTrial(id: string): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await db.execute("DELETE FROM ai_trials WHERE id = $1", [id]);
    });
  }

  async getRescueTimeSnapshotCache(
    weekStartDate: string,
    kind: RescueTimeSnapshotCacheKind,
    credentialFingerprint: string,
  ): Promise<RescueTimeSnapshotCacheEntry | null> {
    const db = await this.getDb();
    return this.selectRescueTimeCacheEntry(
      db,
      buildWeekDates(weekStartDate),
      kind,
      credentialFingerprint,
    );
  }

  private async selectRescueTimeCacheEntry(
    db: SqliteDatabase,
    weekStartDate: string,
    kind: RescueTimeSnapshotCacheKind,
    credentialFingerprint: string,
  ): Promise<RescueTimeSnapshotCacheEntry | null> {
    const rows = await db.select<rescueTimeCacheRows.RescueTimeCacheRow[]>(
      `SELECT ${rescueTimeCacheRows.COLUMNS} FROM rescuetime_snapshot_cache
       WHERE week_start_date = $1 AND kind = $2 AND credential_fingerprint = $3`,
      [weekStartDate, kind, credentialFingerprint],
    );
    const row = rows[0];
    return row ? rescueTimeCacheRows.fromRow(row) : null;
  }

  private async upsertRescueTimeCacheEntry(
    db: SqliteDatabase,
    entry: RescueTimeSnapshotCacheEntry,
  ): Promise<void> {
    await db.execute(
      `INSERT INTO rescuetime_snapshot_cache
         (${rescueTimeCacheRows.COLUMNS})
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT(week_start_date, kind, credential_fingerprint) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at`,
      rescueTimeCacheRows.toParams(entry),
    );
  }

  async saveRescueTimeSnapshotCache(entry: RescueTimeSnapshotCacheEntry): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await this.upsertRescueTimeCacheEntry(db, entry);
    });
  }

  async pruneRescueTimeSnapshotCache(keepFingerprint: string | null): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      if (keepFingerprint === null) {
        await db.execute("DELETE FROM rescuetime_snapshot_cache");
        return;
      }
      await db.execute("DELETE FROM rescuetime_snapshot_cache WHERE credential_fingerprint <> $1", [
        keepFingerprint,
      ]);
    });
  }

  /**
   * Read, merge and upsert inside one `writeExclusive`, so no other queued write can land between
   * the read and the upsert. Uses the open connection directly and never re-enters the queue.
   */
  async mergeRescueTimeObjectiveSecondsCache(input: {
    weekStartDate: string;
    credentialFingerprint: string;
    values: Record<string, { seconds: number; fetchedAt: string; mapping?: string }>;
    fetchedAt: string;
  }): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      const weekStartDate = buildWeekDates(input.weekStartDate);
      const existing = await this.selectRescueTimeCacheEntry(
        db,
        weekStartDate,
        "objective_seconds",
        input.credentialFingerprint,
      );
      const merged = mergeObjectiveSecondsPayload(existing?.payloadJson ?? null, input.values);
      await this.upsertRescueTimeCacheEntry(db, {
        weekStartDate,
        kind: "objective_seconds",
        credentialFingerprint: input.credentialFingerprint,
        payloadJson: JSON.stringify(merged),
        fetchedAt: input.fetchedAt,
      });
    });
  }

  async saveWeeklyObjectiveResult(result: WeeklyObjectiveResult): Promise<void> {
    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);

      const normalized = buildWeekDates(result.weekStartDate);
      const timestamp = nowIso();
      const nextResult: WeeklyObjectiveResult = {
        weekStartDate: normalized,
        objectiveId: result.objectiveId,
        achieved: result.achieved,
        updatedAt: timestamp,
      };

      await db.execute(
        `INSERT INTO weekly_objective_results (${weeklyObjectiveResultsRows.COLUMNS})
       VALUES ($1, $2, $3, $4)
       ON CONFLICT(week_start_date, objective_id) DO UPDATE SET
         achieved = excluded.achieved,
         updated_at = excluded.updated_at`,
        weeklyObjectiveResultsRows.toParams(nextResult),
      );

      const rows = await db.select<weeklyObjectivesRows.WeeklyObjectiveRow[]>(
        `SELECT ${weeklyObjectivesRows.COLUMNS}
         FROM weekly_objectives
         WHERE id = $1`,
        [nextResult.objectiveId],
      );
      const objective = rows[0] ? weeklyObjectivesRows.fromRow(rows[0]) : null;
      if (objective) {
        const nextObjective = objectiveAfterManualAchievement(
          objective,
          normalized,
          nextResult.achieved,
        );
        if (nextObjective.endsOnWeekStartDate !== objective.endsOnWeekStartDate) {
          await this.saveWeeklyObjectiveInternal(tx, nextObjective);
        }
      }
    });
  }

  async getSettings(): Promise<AppSettings> {
    return this.readSettingsRow(await this.getDb());
  }

  private async readSettingsRow(db: SqliteDatabase): Promise<AppSettings> {
    const rows = await db.select<SettingsRow[]>("SELECT value FROM app_settings WHERE id = 1");

    if (rows.length === 0) {
      return defaultAppSettings();
    }

    return normalizeAppSettings(
      JSON.parse(rows[0].value) as Partial<AppSettings>,
      defaultAppSettings(),
    );
  }

  async saveSettings(settings: AppSettings): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await this.writeSettingsRow(db, settings);
    });
  }

  /** Callers must already hold the repository writer slot. */
  private async writeSettingsRow(db: SqliteDatabase, settings: AppSettings): Promise<AppSettings> {
    const normalized = normalizeAppSettings(settings, defaultAppSettings());
    await db.execute(
      `INSERT INTO app_settings (id, value)
       VALUES (1, $1)
       ON CONFLICT(id) DO UPDATE SET value = excluded.value`,
      [JSON.stringify(normalized)],
    );
    return normalized;
  }

  /** Read/apply/write is protected by the writer and rolls back on failure. */
  async updateSettings(updater: SettingsUpdater): Promise<AppSettings> {
    return this.writeTransaction(async (tx) => {
      const current = await this.getSettings();
      return this.writeSettingsRow(transactionDb(tx), updater(current));
    });
  }

  async addPastorCustomVerse(
    candidate: CatalogVerse,
  ): Promise<{ added: boolean; settings: AppSettings }> {
    let added = false;
    const settings = await this.updateSettings((current) => {
      const result = addCustomVerse(current.aiPastorCustomVerses, candidate);
      added = result.added;
      return { ...current, aiPastorCustomVerses: result.customVerses };
    });
    return { added, settings };
  }

  async getAiMessage(
    surface: AiSurface,
    scopeKey: string,
    inputHash: string,
  ): Promise<AiMessage | null> {
    const db = await this.getDb();
    const rows = await db.select<aiMessagesRows.AiMessageRow[]>(
      `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
       WHERE surface = $1 AND scope_key = $2 AND input_hash = $3 AND status = 'ok'
       ORDER BY created_at DESC
       LIMIT 1`,
      [surface, scopeKey, inputHash],
    );

    if (rows.length === 0) {
      return null;
    }

    return aiMessagesRows.fromRow(rows[0]);
  }

  async getAiMessageRecord(
    surface: AiSurface,
    scopeKey: string,
    inputHash: string,
  ): Promise<AiMessage | null> {
    const db = await this.getDb();
    const rows = await db.select<aiMessagesRows.AiMessageRow[]>(
      `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
       WHERE surface = $1 AND scope_key = $2 AND input_hash = $3
       ORDER BY created_at DESC
       LIMIT 1`,
      [surface, scopeKey, inputHash],
    );

    if (rows.length === 0) {
      return null;
    }

    return aiMessagesRows.fromRow(rows[0]);
  }

  async getLatestAiMessage(
    surface: AiSurface,
    scopeKey: string,
    status?: AiMessage["status"],
  ): Promise<AiMessage | null> {
    const db = await this.getDb();
    const rows =
      status === undefined
        ? await db.select<aiMessagesRows.AiMessageRow[]>(
            `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
             WHERE surface = $1 AND scope_key = $2
             ORDER BY created_at DESC, id DESC
             LIMIT 1`,
            [surface, scopeKey],
          )
        : await db.select<aiMessagesRows.AiMessageRow[]>(
            `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
             WHERE surface = $1 AND scope_key = $2 AND status = $3
             ORDER BY created_at DESC, id DESC
             LIMIT 1`,
            [surface, scopeKey, status],
          );

    if (rows.length === 0) {
      return null;
    }

    return aiMessagesRows.fromRow(rows[0]);
  }

  private async insertAiMessage(db: SqliteDatabase, message: AiMessage): Promise<AiMessage> {
    await db.execute(
      `INSERT INTO ai_messages (${aiMessagesRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      aiMessagesRows.toParams(message),
    );

    const rows = await db.select<aiMessagesRows.AiMessageRow[]>(
      `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
       WHERE id = $1`,
      [message.id],
    );

    if (rows.length === 0) {
      throw new Error("AI message insert failed");
    }

    return aiMessagesRows.fromRow(rows[0]);
  }

  async saveAiMessage(message: AiMessage): Promise<AiMessage> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      return this.insertAiMessage(db, message);
    });
  }

  async saveCoachPulseEpisode(
    message: AiMessage,
    proposals: AiProposal[],
  ): Promise<{ message: AiMessage; proposals: AiProposal[] }> {
    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);

      const savedMessage = await this.insertAiMessage(db, message);
      await db.execute(
        `DELETE FROM ai_proposals
           WHERE message_id = $1 AND status = 'pending'`,
        [savedMessage.id],
      );

      const savedProposals: AiProposal[] = [];
      for (const proposal of proposals) {
        await db.execute(
          `INSERT INTO ai_proposals (${aiProposalsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          aiProposalsRows.toParams({ ...proposal, messageId: savedMessage.id }),
        );
        savedProposals.push({ ...proposal, messageId: savedMessage.id });
      }

      return { message: savedMessage, proposals: savedProposals };
    });
  }

  async listAiMessages(surface?: AiSurface, limit = 50): Promise<AiMessage[]> {
    const db = await this.getDb();
    const rows = surface
      ? await db.select<aiMessagesRows.AiMessageRow[]>(
          `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
           WHERE surface = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [surface, limit],
        )
      : await db.select<aiMessagesRows.AiMessageRow[]>(
          `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
           ORDER BY created_at DESC
           LIMIT $1`,
          [limit],
        );

    return rows.map((row) => aiMessagesRows.fromRow(row));
  }

  async listAiMessagesForDate(date: string): Promise<AiMessage[]> {
    const db = await this.getDb();
    const rows = await db.select<aiMessagesRows.AiMessageRow[]>(
      `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
       WHERE scope_key = $1 OR scope_key LIKE $2
       ORDER BY created_at ASC`,
      [date, `${date}#%`],
    );

    return rows.map((row) => aiMessagesRows.fromRow(row));
  }

  async listAiMessagesSince(sinceIso: string, limit = 10_000): Promise<AiMessage[]> {
    const db = await this.getDb();
    const rows = await db.select<aiMessagesRows.AiMessageRow[]>(
      `SELECT ${aiMessagesRows.COLUMNS} FROM ai_messages
       WHERE created_at >= $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [sinceIso, limit],
    );

    return rows.reverse().map((row) => aiMessagesRows.fromRow(row));
  }

  async listAiProposals(messageId: string): Promise<AiProposal[]> {
    const db = await this.getDb();
    const rows = await db.select<aiProposalsRows.AiProposalRow[]>(
      `SELECT ${aiProposalsRows.COLUMNS} FROM ai_proposals
       WHERE message_id = $1
       ORDER BY created_at ASC`,
      [messageId],
    );

    return rows.map((row) => aiProposalsRows.fromRow(row));
  }

  async listAiProposalsSince(sinceIso: string): Promise<AiProposal[]> {
    const db = await this.getDb();
    const rows = await db.select<aiProposalsRows.AiProposalRow[]>(
      `SELECT ${aiProposalsRows.COLUMNS} FROM ai_proposals
       WHERE created_at >= $1
       ORDER BY created_at ASC`,
      [sinceIso],
    );

    return rows.map((row) => aiProposalsRows.fromRow(row));
  }

  async computeAiUsageForMonth(monthKey: string): Promise<AiUsageTotals> {
    const { startIso, endIso } = monthKeyToLocalRange(monthKey);
    const db = await this.getDb();
    // `local` rows, and the `local` and `derived` models, are the app's own: no model was called.
    const rows = await db.select<
      Array<{
        provider: AiProviderId;
        call_count: number;
        tokens_prompt: number | null;
        tokens_completion: number | null;
      }>
    >(
      `SELECT CASE WHEN model GLOB 'claude:*' THEN 'claude'
                   WHEN model GLOB 'chatgpt:*' THEN 'chatgpt'
                   ELSE 'openrouter' END AS provider,
              COUNT(*) AS call_count,
              COALESCE(SUM(tokens_prompt), 0) AS tokens_prompt,
              COALESCE(SUM(tokens_completion), 0) AS tokens_completion
       FROM ai_messages
       WHERE created_at >= $1 AND created_at < $2 AND status != 'local'
         AND model NOT IN ('local', 'derived', '')
       GROUP BY 1`,
      [startIso, endIso],
    );

    return buildAiUsageTotals(
      monthKey,
      rows.map((row) => ({
        provider: row.provider,
        callCount: row.call_count,
        tokensPrompt: row.tokens_prompt ?? 0,
        tokensCompletion: row.tokens_completion ?? 0,
      })),
    );
  }

  async saveAiProposal(proposal: AiProposal): Promise<AiProposal> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await db.execute(
        `INSERT INTO ai_proposals (${aiProposalsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT(id) DO UPDATE SET
        type = excluded.type,
        payload_json = excluded.payload_json,
        status = excluded.status,
        applied_entity_id = excluded.applied_entity_id,
        decided_at = excluded.decided_at`,
        aiProposalsRows.toParams(proposal),
      );

      return proposal;
    });
  }

  async clearPendingAiProposals(messageId: string): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      await db.execute("DELETE FROM ai_proposals WHERE message_id = $1 AND status = 'pending'", [
        messageId,
      ]);
    });
  }

  async expireStaleAiProposals(today: string): Promise<number> {
    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);
      // Only the periods with something pending matter: the pending rows themselves and the
      // messages of the same period, which may supersede them.
      const period = (column: string) => `substr(${column}, 1, instr(${column} || '#', '#') - 1)`;
      const pendingPeriods = `SELECT ${period("m.scope_key")} FROM ai_proposals p
         JOIN ai_messages m ON m.id = p.message_id WHERE p.status = 'pending'`;
      const proposalRows = await db.select<aiProposalsRows.AiProposalRow[]>(
        `SELECT ${aiProposalsRows.COLUMNS} FROM ai_proposals
         WHERE status = 'pending' OR message_id IN (
           SELECT id FROM ai_messages WHERE ${period("scope_key")} IN (${pendingPeriods})
         )`,
      );
      if (!proposalRows.some((row) => row.status === "pending")) return 0;
      const messageRows = await db.select<
        {
          id: string;
          surface: AiMessage["surface"];
          scope_key: string;
          created_at: string;
          status: AiMessage["status"];
        }[]
      >(
        `SELECT id, surface, scope_key, created_at, status FROM ai_messages
         WHERE id IN (SELECT message_id FROM ai_proposals WHERE status = 'pending')
            OR ${period("scope_key")} IN (${pendingPeriods})`,
      );
      const messages = new Map(
        messageRows.map((row) => [
          row.id,
          {
            surface: row.surface,
            scopeKey: row.scope_key,
            createdAt: row.created_at,
            status: row.status,
          },
        ]),
      );
      const rows = proposalRows.map((row) => {
        const proposal = aiProposalsRows.fromRow(row);
        return { proposal, message: messages.get(proposal.messageId) ?? null };
      });

      const activeTaskIds = new Set<string>();
      for (const taskId of referencedTaskIds(rows)) {
        const task = await this.getTaskById(taskId);
        if (task?.status === "active") activeTaskIds.add(taskId);
      }
      const closedWeeks = await db.select<{ week_start_date: string }[]>(
        "SELECT week_start_date FROM weekly_reviews WHERE status = 'closed'",
      );
      const closedMonths = await db.select<{ month_key: string }[]>(
        "SELECT month_key FROM monthly_reviews WHERE status = 'closed'",
      );
      const ids = selectExpiredProposalIds(rows, today, {
        activeTaskIds,
        closedWeeks: new Set(closedWeeks.map((row) => row.week_start_date)),
        closedMonths: new Set(closedMonths.map((row) => row.month_key)),
      });

      const decidedAt = nowIso();
      for (const id of ids) {
        await db.execute(
          "UPDATE ai_proposals SET status = 'expired', decided_at = $1 WHERE id = $2 AND status = 'pending'",
          [decidedAt, id],
        );
      }
      return ids.length;
    });
  }

  async decideAiProposal(
    id: string,
    status: "accepted" | "dismissed",
    appliedEntityId?: string,
  ): Promise<AiProposal> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      const decidedAt = nowIso();
      await db.execute(
        `UPDATE ai_proposals
       SET status = $1, applied_entity_id = $2, decided_at = $3
       WHERE id = $4`,
        [status, appliedEntityId ?? null, decidedAt, id],
      );

      const rows = await db.select<aiProposalsRows.AiProposalRow[]>(
        `SELECT ${aiProposalsRows.COLUMNS} FROM ai_proposals
       WHERE id = $1`,
        [id],
      );

      if (rows.length === 0) {
        throw new Error(`AI proposal not found: ${id}`);
      }

      return aiProposalsRows.fromRow(rows[0]);
    });
  }

  async acceptAiProposal(
    proposalId: string,
    effect: AcceptEffect | null,
  ): Promise<AiProposalAcceptResult> {
    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);
      const rows = await db.select<aiProposalsRows.AiProposalRow[]>(
        `SELECT ${aiProposalsRows.COLUMNS} FROM ai_proposals WHERE id = $1`,
        [proposalId],
      );
      if (!rows[0]) throw new Error(`AI proposal not found: ${proposalId}`);
      const proposal = aiProposalsRows.fromRow(rows[0]);
      if (proposal.status === "accepted") {
        if (effect?.kind === "memory" || effect?.kind === "weeklyObjective") {
          const id =
            proposal.appliedEntityId ??
            (effect.kind === "memory" ? effect.memory.id : effect.objective.id);
          const table = effect.kind === "memory" ? "ai_memories" : "weekly_objectives";
          const existing = await db.select<{ id: string }[]>(
            `SELECT id FROM ${table} WHERE id = $1`,
            [id],
          );
          if (!existing[0])
            throw new Error(
              `${effect.kind === "memory" ? "AI memory" : "Weekly objective"} not found: ${id}`,
            );
        }
        const appliedEntityId =
          proposal.appliedEntityId ??
          (effect?.kind === "memory"
            ? effect.memory.id
            : effect?.kind === "weeklyObjective"
              ? effect.objective.id
              : null);
        return { proposal, appliedEntityId, effectApplied: false };
      }
      if (!effect || proposal.status !== "pending")
        return { proposal, appliedEntityId: null, effectApplied: false };

      let appliedEntityId: string;
      switch (effect.kind) {
        case "memory": {
          const existing = await db.select<{ id: string }[]>(
            "SELECT id FROM ai_memories WHERE id = $1",
            [effect.memory.id],
          );
          appliedEntityId =
            existing[0]?.id ?? (await this.saveAiMemoryInternal(tx, effect.memory)).id;
          break;
        }
        case "weeklyObjective":
          appliedEntityId = (await this.saveWeeklyObjectiveInternal(tx, effect.objective)).id;
          break;
        case "weeklyReview":
          appliedEntityId = (
            await this.patchWeeklyReviewInternal(tx, effect.weekStartDate, effect.patch)
          ).weekStartDate;
          break;
        case "monthlyReview":
          appliedEntityId = (
            await this.patchMonthlyReviewInternal(tx, effect.monthKey, effect.patch)
          ).monthKey;
          break;
        case "dailyEntry":
          await this.patchDailyEntryInternal(tx, effect.date, effect.patch);
          appliedEntityId = effect.date;
          break;
        case "goalEvaluation": {
          const rows = await db.select<annualGoalsRows.AnnualGoalRow[]>(
            `SELECT ${annualGoalsRows.COLUMNS} FROM annual_goals WHERE id = $1`,
            [effect.goalId],
          );
          const goal = rows[0] ? annualGoalsRows.fromRow(rows[0]) : null;
          if (!goal) return { proposal, appliedEntityId: null, effectApplied: false };
          appliedEntityId = (
            await this.saveAnnualGoalInternal(
              tx,
              updateAnnualGoalEvaluation(goal, effect.monthKey, effect.evaluation),
            )
          ).id;
          break;
        }
        case "gtdTask": {
          const task = await this.getTaskById(effect.taskId);
          const next = task ? taskForAcceptEffect(task, effect) : null;
          if (!task || !next) return { proposal, appliedEntityId: null, effectApplied: false };
          await this.saveTaskInternal(tx, next);
          if (effect.action === "drop" && task.recurringTemplateId) {
            const template = await this.requireRecurringTemplate(task.recurringTemplateId);
            await this.persistRecurringTemplate({
              ...cloneRecurringTemplate(template),
              pendingMissedOccurrences: 0,
              updatedAt: nowIso(),
            });
          }
          appliedEntityId = task.id;
          break;
        }
      }
      const decidedAt = nowIso();
      await db.execute(
        `UPDATE ai_proposals SET status = 'accepted', applied_entity_id = $1, decided_at = $2 WHERE id = $3`,
        [appliedEntityId, decidedAt, proposalId],
      );
      return {
        proposal: { ...proposal, status: "accepted", appliedEntityId, decidedAt },
        appliedEntityId,
        effectApplied: true,
      };
    });
  }

  async listAiMemories(filters: AiMemoryFilters = {}): Promise<AiMemory[]> {
    const db = await this.getDb();
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.status) {
      const statuses = Array.isArray(filters.status) ? filters.status : [filters.status];
      clauses.push(
        `status IN (${statuses.map((_, index) => `$${params.length + index + 1}`).join(", ")})`,
      );
      params.push(...statuses);
    }

    if (filters.kind) {
      const kinds = Array.isArray(filters.kind) ? filters.kind : [filters.kind];
      clauses.push(
        `kind IN (${kinds.map((_, index) => `$${params.length + index + 1}`).join(", ")})`,
      );
      params.push(...kinds);
    }

    if (typeof filters.pinned === "boolean") {
      clauses.push(`pinned = $${params.length + 1}`);
      params.push(filters.pinned ? 1 : 0);
    }

    if (filters.activeOnDate) {
      clauses.push(`(expires_at IS NULL OR expires_at >= $${params.length + 1})`);
      params.push(filters.activeOnDate);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await db.select<aiMemoriesRows.AiMemoryRow[]>(
      `SELECT ${aiMemoriesRows.COLUMNS} FROM ai_memories
       ${where}
       ORDER BY created_at DESC`,
      params,
    );

    return rows.map((row) => aiMemoriesRows.fromRow(row));
  }

  async saveAiMemory(memory: AiMemory): Promise<AiMemory> {
    return this.writeTransaction(async (tx) => {
      return this.saveAiMemoryInternal(tx, memory);
    });
  }

  /**
   * Transaction-scoped memory upsert. Callers must already hold an open writer slot
   * (via `writeTransaction`) and must not re-enter the writer from here.
   */
  private async saveAiMemoryInternal(tx: TxContext, memory: AiMemory): Promise<AiMemory> {
    const db = transactionDb(tx);

    await db.execute(
      `INSERT INTO ai_memories (${aiMemoriesRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        statement = excluded.statement,
        detail = excluded.detail,
        confidence = excluded.confidence,
        source = excluded.source,
        status = excluded.status,
        evidence_from = excluded.evidence_from,
        evidence_to = excluded.evidence_to,
        last_confirmed_at = excluded.last_confirmed_at,
        expires_at = excluded.expires_at,
        pinned = excluded.pinned`,
      aiMemoriesRows.toParams(memory),
    );

    const rows = await db.select<aiMemoriesRows.AiMemoryRow[]>(
      `SELECT ${aiMemoriesRows.COLUMNS} FROM ai_memories
       WHERE id = $1`,
      [memory.id],
    );

    if (rows.length === 0) {
      throw new Error("AI memory upsert failed");
    }

    return aiMemoriesRows.fromRow(rows[0]);
  }

  async archiveAiMemory(
    id: string,
    reason: "expired" | "contradicted" | "resolved",
  ): Promise<void> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      const rows = await db.select<aiMemoriesRows.AiMemoryRow[]>(
        `SELECT ${aiMemoriesRows.COLUMNS} FROM ai_memories
       WHERE id = $1`,
        [id],
      );

      if (rows.length === 0) {
        throw new Error(`AI memory not found: ${id}`);
      }

      const existing = aiMemoriesRows.fromRow(rows[0]);
      const status = reason === "contradicted" ? "contradicted" : "archived";
      const detailSuffix = `[archive:${reason}]`;
      const detail = existing.detail.includes(detailSuffix)
        ? existing.detail
        : `${existing.detail}${existing.detail ? " " : ""}${detailSuffix}`.trim();

      await db.execute(
        `UPDATE ai_memories
       SET status = $1, detail = $2, last_confirmed_at = $3
       WHERE id = $4`,
        [status, detail, nowIso(), id],
      );
    });
  }

  async getStorageInfo(): Promise<StorageInfo> {
    const native = await invoke<NativeStoragePaths>("resolve_storage_paths");
    const settings = await this.getSettings();
    return {
      ...native,
      backupDir: isBackupDestinationConfigured(settings.backupDestinationDir)
        ? resolveBackupDir(settings.backupDestinationDir, native.environment)
        : "",
    };
  }

  async createBackup(
    kind: "manual" | "auto" = "manual",
    options: BackupOptions = {},
  ): Promise<BackupResult> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      const settings = await this.getSettings();
      if (!isBackupDestinationConfigured(settings.backupDestinationDir)) {
        throw new Error(t("backup.missingDestination", { ns: "settings" }));
      }
      // Before anything is written: a full copy of the database must never land in the folder that
      // is shared with the work account. This covers the stored settings, the auto-backup scheduler,
      // manual backups and the sync safety backup alike.
      if (backupDestinationOverlap(settings) !== null) {
        throw new BackupDestinationError(t("backup.overlapsSyncFolder", { ns: "settings" }));
      }
      const deviceId = await this.backupDeviceId(settings, options);

      const storageInfo = await invoke<NativeStoragePaths>("resolve_storage_paths");
      let backupDir: string;
      try {
        backupDir = await invoke<string>("ensure_backup_dir", {
          destinationDir: settings.backupDestinationDir,
          environment: storageInfo.environment,
          ...(settings.syncProfile === "work" ? { profile: "work" } : {}),
        });
      } catch (error) {
        throw toBackupDirError(error);
      }
      const createdAt = new Date().toISOString();
      const backupPath = `${backupDir}/${buildBackupFileName(createdAt, kind, deviceId)}`;
      const escapedPath = backupPath.replace(/'/g, "''");

      logDebug("info", "storage.backup", "Creation d'un backup SQLite", {
        kind,
        backupPath,
      });

      await db.execute(`VACUUM INTO '${escapedPath}'`);

      try {
        const prune = await invoke<{ deletedPaths: string[]; failed: string[]; keptCount: number }>(
          "prune_backups",
          {
            destinationDir: settings.backupDestinationDir,
            environment: storageInfo.environment,
            ...(settings.syncProfile === "work" ? { profile: "work" } : {}),
            // Whenever the file name carries the device tag, retention counts that tag's group.
            ...(deviceId === undefined ? {} : { deviceId }),
          },
        );
        if (prune.failed.length > 0) {
          logDebug("error", "storage.backup", "Retention des backups partielle", prune);
        } else {
          logDebug("info", "storage.backup", "Retention des backups appliquee", prune);
        }
      } catch (error) {
        logDebug(
          "error",
          "storage.backup",
          "Retention des backups echouee",
          formatUnknownError(error),
        );
      }

      return {
        backupPath,
        createdAt,
      };
    });
  }

  /**
   * The device id a backup is named and pruned with: the caller's, or this device's own while
   * multi-device sync is enabled (so every backup in a shared folder is tagged), else `undefined`
   * (the legacy name). "Its own" is the id in the NATIVE device-id file, never the `sync_identity`
   * row: a database copied or restored from another laptop carries that laptop's identity, and
   * naming or pruning backups under its tag would evict its snapshots. An id that is not a device
   * id, or a native id that cannot be read, falls back to the legacy name and never throws: a
   * backup comes first.
   */
  private async backupDeviceId(
    settings: AppSettings,
    options: BackupOptions,
  ): Promise<string | undefined> {
    let candidate = options.deviceId;
    if (candidate === undefined && settings.multiDeviceSyncEnabled) {
      try {
        candidate = await this.readNativeDeviceId();
      } catch (error) {
        logDebug(
          "warn",
          "storage.backup",
          "Identifiant d'appareil illisible: nom de backup historique",
          error,
        );
        return undefined;
      }
    }
    if (candidate === undefined) return undefined;
    if (isValidDeviceId(candidate)) return candidate;
    logDebug("warn", "storage.backup", "Identifiant d'appareil invalide: nom de backup historique");
    return undefined;
  }

  async importGoogleTasksExport(rawJson: unknown): Promise<GtdImportSummary> {
    const payload = buildGoogleTasksImport(rawJson);

    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);

      for (const context of payload.contexts) {
        await db.execute(
          `INSERT INTO gtd_contexts (${contextsRows.COLUMNS})
             VALUES ($1, $2, $3, $4)
             ON CONFLICT(id) DO NOTHING`,
          contextsRows.toParams(context),
        );
      }

      for (const project of payload.projects) {
        await db.execute(
          `INSERT INTO gtd_projects (${projectsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ON CONFLICT(id) DO NOTHING`,
          projectsRows.toParams(project),
        );
      }

      for (const task of payload.tasks) {
        await this.persistTask(task, "ignore");
      }

      return payload.summary;
    });
  }

  async getGtdOverview(): Promise<{
    taskCount: number;
    projectCount: number;
    contextCount: number;
  }> {
    const db = await this.getDb();
    const [taskRows, projectRows, contextRows] = await Promise.all([
      db.select<{ count: number }[]>("SELECT COUNT(*) as count FROM gtd_tasks"),
      db.select<{ count: number }[]>("SELECT COUNT(*) as count FROM gtd_projects"),
      db.select<{ count: number }[]>("SELECT COUNT(*) as count FROM gtd_contexts"),
    ]);

    return {
      taskCount: Number(taskRows[0]?.count ?? 0),
      projectCount: Number(projectRows[0]?.count ?? 0),
      contextCount: Number(contextRows[0]?.count ?? 0),
    };
  }

  async moveTasksWithContextToBucket(contextId: string, bucket: Task["bucket"]): Promise<number> {
    return this.writeExclusive(async () => {
      const updates = selectTasksForBucketNormalization(
        await this.getAllTasks(),
        hasContext(contextId),
        bucket,
        nowIso(),
      );

      for (const updated of updates) {
        await this.persistTask(updated);
      }

      return updates.length;
    });
  }

  async moveTasksWithScheduledDatesToBucket(bucket: Task["bucket"]): Promise<number> {
    return this.writeExclusive(async () => {
      const updates = selectTasksForBucketNormalization(
        await this.getAllTasks(),
        hasScheduledDate,
        bucket,
        nowIso(),
      );

      for (const updated of updates) {
        await this.persistTask(updated);
      }

      return updates.length;
    });
  }

  async collapseGoogleRecurringTasks(rawJson: unknown): Promise<number> {
    return this.writeExclusive(async () => {
      const payload = buildGoogleTasksImport(rawJson);

      for (const context of payload.contexts) {
        await this.ensureContextsExist([context.id]);
      }

      const { upserts, deleteIds } = planGoogleRecurringCollapse(
        payload,
        await this.getAllTasks(),
        nowIso(),
      );

      for (const task of upserts) {
        await this.persistTask(task);
      }

      await this.deleteTasksByIds(deleteIds);

      return upserts.length;
    });
  }

  async listContexts(): Promise<TaskContext[]> {
    const db = await this.getDb();
    const rows = await db.select<contextsRows.ContextRow[]>(
      `SELECT ${contextsRows.COLUMNS} FROM gtd_contexts ORDER BY name ASC`,
    );
    return rows.map((row) => contextsRows.fromRow(row));
  }

  async saveContext(context: TaskContext): Promise<TaskContext> {
    return this.writeExclusive(async () => {
      const db = await this.getDb();
      const timestamp = nowIso();
      const nextName = context.name.trim();

      if (!nextName) {
        throw new Error("Le nom du contexte est requis.");
      }

      const duplicateRows = await db.select<{ id: string }[]>(
        "SELECT id FROM gtd_contexts WHERE LOWER(name) = LOWER($1) AND id != $2 LIMIT 1",
        [nextName, context.id],
      );

      if (duplicateRows.length > 0) {
        throw new Error(`Le contexte "${nextName}" existe deja.`);
      }

      const previousRows = await db.select<contextsRows.ContextRow[]>(
        `SELECT ${contextsRows.COLUMNS} FROM gtd_contexts WHERE id = $1 LIMIT 1`,
        [context.id],
      );

      const previous = previousRows[0];
      const nextContext: TaskContext = {
        id: context.id,
        name: nextName,
        createdAt: previous?.created_at ?? context.createdAt ?? timestamp,
        updatedAt: timestamp,
      };

      await db.execute(
        `INSERT INTO gtd_contexts (${contextsRows.COLUMNS})
       VALUES ($1, $2, $3, $4)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         updated_at = excluded.updated_at`,
        contextsRows.toParams(nextContext),
      );

      return nextContext;
    });
  }

  async listProjects(filters = {}): Promise<Project[]> {
    const db = await this.getDb();
    const rows = await db.select<projectsRows.ProjectRow[]>(
      `SELECT ${projectsRows.COLUMNS} FROM gtd_projects`,
    );
    return filterProjects(
      rows.map((row) => projectsRows.fromRow(row)),
      filters,
    );
  }

  async saveProject(project: Project): Promise<Project> {
    return this.writeTransaction((tx) => this.saveProjectInternal(tx, project));
  }

  private async saveProjectInternal(tx: TxContext, project: Project): Promise<Project> {
    const db = transactionDb(tx);

    const timestamp = nowIso();
    const previous = project.id ? await this.getProjectById(project.id) : null;
    const nextProject: Project = {
      ...cloneProject(project),
      id: project.id || createEntityId("project"),
      title: project.title.trim(),
      notes: project.notes.trim(),
      statusChangedAt:
        previous && previous.status !== project.status
          ? timestamp
          : project.statusChangedAt || previous?.statusChangedAt || project.createdAt || timestamp,
      updatedAt: timestamp,
      createdAt: project.createdAt || timestamp,
    };

    await this.ensureContextsExist(nextProject.contextIds);
    await db.execute(
      `INSERT INTO gtd_projects (${projectsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            status = excluded.status,
            status_changed_at = excluded.status_changed_at,
            notes = excluded.notes,
            context_ids_json = excluded.context_ids_json,
            source = excluded.source,
            source_external_id = excluded.source_external_id,
            updated_at = excluded.updated_at`,
      projectsRows.toParams(nextProject),
    );

    // A status change (e.g. resuming a paused project) can make it eligible for
    // auto-promotion; pausing/completing/cancelling it must stop future auto-promotion.
    await this.reconcileProjectsInternal(tx, [nextProject.id]);

    return nextProject;
  }

  async listTasks(filters = {}): Promise<Task[]> {
    const tasks = await this.getAllTasks();
    return filterTasks(tasks, filters);
  }

  async listTaskEvents(filters: TaskEventFilters = {}): Promise<TaskEvent[]> {
    const events = filters.includeVoided ? await this.getRawEvents() : await this.getAllEvents();
    const types = filters.types;
    return types ? events.filter((event) => types.includes(event.type)) : events;
  }

  async listRecurringTaskTemplates(filters = {}) {
    const templates = await this.getAllRecurringTemplates();
    return filterRecurringTemplates(templates, filters);
  }

  async saveRecurringTaskTemplate(template: RecurringTaskTemplate): Promise<RecurringTaskTemplate> {
    return this.writeExclusive(async () => {
      const timestamp = nowIso();
      const previous = template.id ? await this.getRecurringTemplateById(template.id) : null;
      const nextTemplate = createRecurringTemplate({
        ...cloneRecurringTemplate(template),
        id: template.id || createEntityId("recurring-template"),
        title: template.title,
        startDate: template.startDate,
        createdAt: previous?.createdAt ?? template.createdAt ?? timestamp,
        statusChangedAt:
          previous && previous.status !== template.status
            ? timestamp
            : template.statusChangedAt || previous?.statusChangedAt || timestamp,
        updatedAt: timestamp,
      });

      await this.persistRecurringTemplate(nextTemplate);
      const activeTask = await this.findActiveRecurringTask(nextTemplate.id);
      if (activeTask) {
        await this.persistTask(syncActiveTaskWithTemplate(activeTask, nextTemplate));
      }
      return cloneRecurringTemplate(nextTemplate);
    });
  }

  async pauseRecurringTaskTemplate(id: string) {
    return this.setTemplateStatus(id, "paused");
  }

  async resumeRecurringTaskTemplate(id: string) {
    return this.setTemplateStatus(id, "active");
  }

  async cancelRecurringTaskTemplate(id: string) {
    return this.setTemplateStatus(id, "cancelled");
  }

  private async setTemplateStatus(
    id: string,
    status: RecurringTaskTemplate["status"],
  ): Promise<RecurringTaskTemplate> {
    return this.writeExclusive(async () => {
      const template = await this.requireRecurringTemplate(id);
      const nextTemplate = syncTemplateStatusChange(template, status);
      await this.persistRecurringTemplate(nextTemplate);
      if (status === "cancelled") {
        const activeTask = await this.findActiveRecurringTask(id);
        if (activeTask) {
          await this.persistTask(cancelActiveTaskForTemplate(activeTask, nowIso()));
        }
      }
      return cloneRecurringTemplate(nextTemplate);
    });
  }

  async generateDueRecurringTasks(date: string): Promise<number> {
    return this.writeExclusive(async () => {
      const templates = await this.getAllRecurringTemplates();
      const today = getTodayDate();
      const horizon = recurrenceGenerationHorizon(date, today);
      let changedCount = 0;

      for (const original of templates) {
        if (original.status !== "active") {
          continue;
        }

        const instance = await this.findRecurringInstance(original.id);
        const prepared = planRecurrencePreparation(original, instance, today, nowIso());
        if (prepared.templateChanged) {
          await this.persistRecurringTemplate(prepared.template);
        }
        if (prepared.instanceUpdate) {
          const { previousTask, nextTask } = prepared.instanceUpdate;
          await this.persistTask(nextTask);
          await this.persistEvents(buildLifecycleEvents(previousTask, nextTask));
        }

        const plan = planDueRecurrenceGeneration(
          prepared.template,
          prepared.activeTask,
          horizon,
          nowIso(),
        );
        if (!plan) {
          continue;
        }

        await this.persistTask(plan.nextTask);
        await this.persistEvents(buildLifecycleEvents(plan.previousTask, plan.nextTask));
        await this.persistRecurringTemplate({
          ...cloneRecurringTemplate(prepared.template),
          ...plan.templatePatch,
        });

        changedCount += 1;
      }

      return changedCount;
    });
  }

  async promoteDueScheduledTasks(date: string): Promise<number> {
    return this.writeTransaction(async (tx) => {
      const snapshot = await this.getAllTasks();
      const updated = selectDueScheduledPromotions(snapshot, date, nowIso());
      if (updated.length === 0) {
        return 0;
      }
      await this.persistPromotions(tx, snapshot, updated);
      await this.reconcileProjectsInternal(
        tx,
        updated.map((task) => task.projectId),
      );
      return updated.length;
    });
  }

  private async persistPromotions(
    tx: TxContext,
    snapshot: Task[],
    updated: Task[],
  ): Promise<string[]> {
    transactionDb(tx);
    const previousById = new Map(snapshot.map((task) => [task.id, task] as const));

    // Promotion capture (specs/done/calendar-sync.md): the instant before
    // `scheduledFor` is cleared is the only place it still exists. Goes directly
    // through `getCalendarSyncStore()`, never through the public repository methods
    // (those would re-enter `runExclusive`, which is not reentrant).
    const calendarSyncSettings = await this.getCalendarSyncStore().getSettings();
    const captureActive = isCalendarSyncCaptureActive(calendarSyncSettings);

    const eventIds: string[] = [];

    for (const next of updated) {
      const previous = previousById.get(next.id) ?? null;
      await this.persistTask(next);
      const localEventDate = toLocalDateString(next.updatedAt);
      eventIds.push(
        ...(await this.persistEvents(
          buildLifecycleEvents(previous, next).map((event) => ({
            ...event,
            eventDate: localEventDate,
          })),
        )),
      );

      if (captureActive && previous) {
        const occurrenceKey = calendarOccurrenceKeyFor(previous);
        if (occurrenceKey !== null) {
          const existingLink = await this.getCalendarSyncStore().getLink(
            previous.id,
            occurrenceKey,
          );
          const captureLink = buildCalendarSyncCaptureLink(
            previous,
            existingLink,
            calendarSyncSettings,
            next.updatedAt,
          );
          if (captureLink) {
            await this.getCalendarSyncStore().saveLink(captureLink);
          }
        }
      }
    }
    return eventIds;
  }

  async listRecurringPreviewOccurrences(rangeStart: string, rangeEnd: string) {
    const [templates, tasks] = await Promise.all([
      this.getAllRecurringTemplates(),
      this.getAllTasks(),
    ]);
    return buildRecurringPreviewOccurrences(templates, tasks, rangeStart, rangeEnd);
  }

  async applyRecurringEditScope(
    taskId: string,
    scope: RecurringEditScope,
    changes: RecurringTaskChanges,
  ) {
    const task = await this.requireTask(taskId);
    if (!task.recurringTemplateId) {
      return this.saveTask({
        ...task,
        ...changes,
      });
    }

    if (scope === "occurrence") {
      return this.saveTask(mergeOccurrenceEdit(task, changes));
    }

    const template = await this.requireRecurringTemplate(task.recurringTemplateId);
    const nextTemplate = applySeriesChangesToTemplate(template, changes);
    await this.saveRecurringTaskTemplate(nextTemplate);
    return this.saveTask(syncActiveTaskWithTemplate(task, nextTemplate));
  }

  async createTask(input: Parameters<AppRepository["createTask"]>[0]): Promise<Task> {
    return this.writeTransaction(async (tx) => (await this.createTaskInternal(tx, input)).task);
  }

  /** Reuses the caller's transaction so generation checks and inserts share one writer slot. */
  private async createTaskInternal(
    tx: TxContext,
    input: Parameters<AppRepository["createTask"]>[0],
  ): Promise<TaskWriteResult> {
    transactionDb(tx);

    const draft = createTaskFromInput(input);
    const allTasks = await this.getAllTasks();
    const nextTask = adjustPlannedFieldsForSave(null, draft, allTasks);
    await this.assertPlannedProjectExists(tx, nextTask);

    await this.persistTask(nextTask);
    const eventIds = await this.persistEvents(buildLifecycleEvents(null, nextTask));
    const reconciled = await this.reconcileProjectsInternal(tx, [nextTask.projectId]);

    const stored = await this.getTaskById(nextTask.id);
    return {
      task: cloneTask(stored ?? nextTask),
      eventIds: [...eventIds, ...reconciled.eventIds],
      sideEffects: reconciled.changes.filter((change) => change.after.id !== nextTask.id),
    };
  }

  async saveTask(task: Task): Promise<Task> {
    return this.writeTransaction(async (tx) => {
      transactionDb(tx);

      return (await this.saveTaskInternal(tx, task)).task;
    });
  }

  /**
   * Transaction-scoped task save: validates/derives Planned invariants, persists the task,
   * emits lifecycle events, and reconciles every affected project. Callers must already hold
   * an active transaction context (via `writeTransaction`) and must not re-enter
   * the writer or open a nested transaction from here.
   */
  private async saveTaskInternal(tx: TxContext, task: Task): Promise<TaskWriteResult> {
    transactionDb(tx);

    const previous = await this.getTaskById(task.id);
    const allTasks = await this.getAllTasks();
    const adjusted = adjustPlannedFieldsForSave(previous, task, allTasks);
    const nextTask: Task = {
      ...cloneTask(adjusted),
      title: adjusted.title.trim(),
      notes: adjusted.notes.trim(),
      updatedAt: nowIso(),
    };
    await this.assertPlannedProjectExists(tx, nextTask);

    await this.persistTask(nextTask);
    const eventIds = await this.persistEvents(buildLifecycleEvents(previous, nextTask));
    const reconciled = await this.reconcileProjectsInternal(tx, [
      previous?.projectId,
      nextTask.projectId,
    ]);

    const stored = await this.getTaskById(nextTask.id);
    return {
      task: cloneTask(stored ?? nextTask),
      eventIds: [...eventIds, ...reconciled.eventIds],
      sideEffects: reconciled.changes.filter((change) => change.after.id !== nextTask.id),
    };
  }

  /**
   * A Planned task must reference a project that actually exists; a stale or unknown id
   * would silently become an orphaned, never-promoted Planned task (reconciliation no-ops
   * when `getProjectById` returns null). Must run inside the caller's open transaction.
   */
  private async assertPlannedProjectExists(tx: TxContext, task: Task): Promise<void> {
    transactionDb(tx);

    if (task.bucket !== "planned" || !task.projectId) {
      return;
    }

    const project = await this.getProjectById(task.projectId);
    if (!project) {
      throw new Error(`Le projet ${task.projectId} est introuvable`);
    }
  }

  async moveTask(
    taskId: string,
    bucket: Task["bucket"],
    contextIds: string[],
    projectId?: string | null,
  ): Promise<Task> {
    const current = await this.requireTask(taskId);
    return this.saveTask({
      ...current,
      bucket,
      contextIds: [...contextIds],
      projectId: projectId ?? current.projectId,
    });
  }

  async scheduleTask(taskId: string, scheduledFor: string | null): Promise<Task> {
    const current = await this.requireTask(taskId);

    return this.saveTask(applyScheduleChange(current, scheduledFor));
  }

  async promotePlannedTask(taskId: string): Promise<Task> {
    return this.writeTransaction(async (tx) => {
      transactionDb(tx);

      // Re-read the task and project from the open connection rather than a snapshot
      // taken before the writer slot was acquired: another queued mutation (e.g. a
      // completion or a project pause) may have run first, and eligibility must be
      // evaluated against current DB state, not a stale read.
      const task = assertPlannedTaskActionable(taskId, await this.getTaskById(taskId));
      assertPlannedProjectActive(await this.getProjectById(task.projectId));

      return (await this.saveTaskInternal(tx, { ...task, bucket: "next_action" })).task;
    });
  }

  async movePlannedTask(taskId: string, direction: "up" | "down"): Promise<Task[]> {
    return this.writeTransaction(async (tx) => {
      transactionDb(tx);

      const task = assertPlannedTaskActionable(taskId, await this.requireTask(taskId));

      const allTasks = await this.getAllTasks();
      const updates = swapPlannedOrder(allTasks, taskId, direction, nowIso());
      if (!updates) {
        throw new Error(`La tache ${taskId} n'est pas planifiee et active`);
      }

      if (updates.length === 0) {
        return [cloneTask(task)];
      }

      for (const updated of updates) {
        await this.persistTask(updated);
      }

      const stored = await Promise.all(updates.map((updated) => this.getTaskById(updated.id)));
      return stored.map((row, index) => cloneTask(row ?? updates[index]));
    });
  }

  /**
   * Deduplicates project ids and reconciles each once; used after every task mutation.
   * The branded context enforces transaction scope; this never re-enters the writer.
   */
  private async reconcileProjectsInternal(
    tx: TxContext,
    projectIds: Array<string | null | undefined>,
  ): Promise<ReconcileProjectsResult> {
    transactionDb(tx);

    const uniqueIds = [...new Set(projectIds.filter((id): id is string => Boolean(id)))];
    const result: ReconcileProjectsResult = { eventIds: [], changes: [] };
    for (const projectId of uniqueIds) {
      const outcome = await this.reconcileProjectNextActionInternal(tx, projectId);
      result.eventIds.push(...outcome.eventIds);
      result.changes.push(...outcome.changes);
    }
    return result;
  }

  /**
   * Promotes at most one planned task when the project is active and has zero active next
   * actions, then compacts the remaining planned queue.
   */
  private async reconcileProjectNextActionInternal(
    tx: TxContext,
    projectId: string,
  ): Promise<ReconcileProjectsResult> {
    transactionDb(tx);

    const project = await this.getProjectById(projectId);
    const tasksSnapshot = await this.getAllTasks();
    const outcome = reconcileProjectPlannedTasks(tasksSnapshot, project, nowIso());

    const result: ReconcileProjectsResult = { eventIds: [], changes: [] };
    if (outcome.updatedTasks.length === 0) {
      return result;
    }

    const previousById = new Map(tasksSnapshot.map((task) => [task.id, task] as const));

    for (const updated of outcome.updatedTasks) {
      await this.persistTask(updated);
      const before = previousById.get(updated.id);
      if (before) result.changes.push({ before, after: updated });

      if (updated.id === outcome.promotedTaskId) {
        const previous = previousById.get(updated.id) ?? null;
        // Auto-promotion lifecycle events must use the local calendar date, never a UTC
        // slice of the instant timestamp: near local midnight those diverge by a day.
        const localEventDate = toLocalDateString(updated.updatedAt);
        result.eventIds.push(
          ...(await this.persistEvents(
            buildLifecycleEvents(previous, updated).map((event) => ({
              ...event,
              eventDate: localEventDate,
            })),
          )),
        );
      }
    }
    return result;
  }

  listAssistantClients(): Promise<AssistantClient[]> {
    return this.readAssistant((host) => host.store.listClients());
  }

  saveAssistantClient(client: AssistantClient): Promise<void> {
    return this.assistantTransaction((host) => host.store.saveClient(client));
  }

  updateAssistantClient(
    id: string,
    change: AssistantClientPatch | ((current: AssistantClient) => AssistantClientPatch),
  ): Promise<AssistantClient | null> {
    return this.assistantTransaction(async (host) => {
      const current = await host.store.getClient(id);
      if (!current) return null;
      const patch = typeof change === "function" ? change(current) : change;
      const next = { ...current, ...patch };
      await host.store.saveClient(next);
      return next;
    });
  }

  startAssistantRun(input: {
    clientId: string;
    kind: AssistantRunKind;
    scopeKey: string;
  }): Promise<AssistantRun> {
    return this.assistantTransaction((host) => startRun(host, input));
  }

  finishAssistantRun(
    id: string,
    status: AssistantRunStatus,
    summary: string,
  ): Promise<AssistantRun> {
    return this.assistantTransaction((host) => finishRun(host, id, status, summary));
  }

  submitAssistantAction(input: AssistantSubmitInput): Promise<AssistantOutcome> {
    const snapshot = structuredClone(input);
    return this.assistantTransaction((host) => submitAction(host, snapshot));
  }

  decideAssistantAction(
    id: string,
    decision: "accept" | "dismiss",
    input?: AssistantDecisionInput,
  ): Promise<AssistantOutcome> {
    const snapshot = structuredClone(input);
    return this.assistantTransaction((host) => decideAction(host, id, decision, snapshot));
  }

  async answerAssistantQuestion(id: string, answer: AssistantAnswer) {
    return this.assistantTransaction((host) => answerQuestion(host, id, answer));
  }

  async undoAssistantActions(ids: string[]): Promise<AssistantUndoResult[]> {
    const wanted = new Set(ids);
    const ordered = undoOrder(
      (await this.listAssistantActions()).filter((action) => wanted.has(action.id)),
    );
    const known = new Set(ordered.map((action) => action.id));
    const results: AssistantUndoResult[] = [];
    for (const action of ordered) {
      results.push(await this.assistantTransaction((host) => undoAction(host, action.id)));
    }
    for (const id of wanted) {
      if (!known.has(id)) results.push({ actionId: id, status: "unavailable" });
    }
    return results;
  }

  listAssistantRuns(filters?: AssistantRunFilters): Promise<AssistantRun[]> {
    return this.readAssistant((host) => host.store.listRuns(filters));
  }

  listAssistantActions(filters?: AssistantActionFilters): Promise<AssistantAction[]> {
    return this.readAssistant((host) => host.store.listActions(filters));
  }

  sweepAssistantActions(now: string): Promise<{ expired: number; purged: number }> {
    return this.assistantTransaction((host) => sweepActions(host, now));
  }

  private readAssistant<T>(work: (host: AssistantHost) => Promise<T>): Promise<T> {
    return this.writeQueue.runBehindWriters(() => work(this.assistantHost(null)));
  }

  private assistantTransaction<T>(work: (host: AssistantHost) => Promise<T>): Promise<T> {
    return this.writeTransaction((tx) => work(this.assistantHost(tx)));
  }

  /** `tx` is null for reads, which only use the store. */
  private assistantHost(tx: TxContext | null): AssistantHost {
    const open = (): TxContext => {
      if (!tx) throw new Error("This assistant operation needs a transaction");
      return tx;
    };
    return {
      store: new AssistantSqliteStore(() => this.getDb()),
      // Its own transactions would nest in the journal's: it joins that one instead.
      finance: new FinanceSqliteStore(() => this.getDb(), { joinsTransaction: true }),
      settings: () => this.getSettings(),
      getDailyEntry: async (date) => (await this.listDailyEntryViews([date]))[0],
      patchDailyEntry: async (date, patch) => {
        await this.patchDailyEntryInternal(open(), date, patch);
      },
      getWeeklyReview: (weekStart) => this.getWeeklyReview(weekStart),
      patchWeeklyNotes: async (weekStart, notes) => {
        await this.patchWeeklyReviewInternal(open(), weekStart, { notes });
      },
      getMonthlyReview: (monthKey) => this.getMonthlyReview(monthKey),
      patchMonthlyNotes: async (monthKey, notes) => {
        await this.patchMonthlyReviewInternal(open(), monthKey, { notes });
      },
      countWeeklyObjectives: async () => (await this.listWeeklyObjectives()).length,
      saveWeeklyObjective: (objective) => this.saveWeeklyObjectiveInternal(open(), objective),
      getAnnualGoal: async (id) =>
        (await this.listAnnualGoals()).find((goal) => goal.id === id) ?? null,
      saveAnnualGoal: async (goal) => {
        await this.saveAnnualGoalInternal(open(), goal);
      },
      saveMemory: async (memory) => {
        await this.saveAiMemoryInternal(open(), memory);
      },
      savePriorities: async (slot, priorities) => {
        const current = await this.getSettings();
        await this.writeSettingsRow(transactionDb(open()), { ...current, [slot]: priorities });
      },
      saveDayPlan: async (slot, proposal) => {
        const current = await this.getSettings();
        await this.writeSettingsRow(transactionDb(open()), { ...current, [slot]: proposal });
      },
      getTask: (id) => this.getTaskById(id),
      getProject: (id) => this.getProjectById(id),
      contextIds: async () => (await this.listContexts()).map((context) => context.id),
      isInUse: (table, id) => this.isReferenced(table, id),
      createTask: (input) => this.createTaskInternal(open(), input),
      promoteIfDue: async (task) => {
        const [next] = selectDueScheduledPromotions([task], getTodayDate(), nowIso());
        if (!next) return { task, eventIds: [], sideEffects: [] };
        const eventIds = await this.persistPromotions(open(), [task], [next]);
        const reconciled = await this.reconcileProjectsInternal(open(), [next.projectId]);
        return {
          task: (await this.getTaskById(next.id)) ?? next,
          eventIds: [...eventIds, ...reconciled.eventIds],
          sideEffects: reconciled.changes.filter((change) => change.after.id !== next.id),
        };
      },
      saveTask: (task) => this.saveTaskInternal(open(), task),
      closeTask: (task, status) => this.closeTaskInternal(open(), task, status),
      createProject: (input) => this.saveProjectInternal(open(), createProjectDraft(input)),
      restoreTask: (task) => this.persistTask(task),
      restoreProject: async (project) => {
        await this.saveProjectInternal(open(), project);
      },
      deleteTask: (id) => this.deleteTasksByIds([id]),
      deleteProject: async (id) => {
        const db = await this.getDb();
        await db.execute("DELETE FROM gtd_projects WHERE id = $1", [id]);
      },
      voidEvents: async (eventIds) => {
        const wanted = new Set(eventIds);
        const events = (await this.getRawEvents()).filter((event) => wanted.has(event.id));
        await this.persistEvents(buildVoidEvents(events));
      },
      reconcileProjects: async (projectIds) => {
        await this.reconcileProjectsInternal(open(), projectIds);
      },
    };
  }

  private async isReferenced(table: AssistantEntityTable, id: string): Promise<boolean> {
    const db = await this.getDb();
    const references =
      table === "gtd_projects"
        ? [
            ["gtd_tasks", "project_id"],
            ["recurring_task_templates", "project_id"],
            ["time_entries", "project_id"],
            ["time_allocation_rules", "project_id"],
          ]
        : [
            ["gtd_tasks", "parent_task_id"],
            ["pomodoro_segments", "task_id"],
            ["time_entries", "task_id"],
            ["time_allocation_rules", "task_id"],
          ];
    for (const [referencing, column] of references) {
      const rows = await db.select<unknown[]>(
        `SELECT 1 FROM ${referencing} WHERE ${column} = $1 LIMIT 1`,
        [id],
      );
      if (rows.length > 0) return true;
    }
    if (table === "gtd_projects") return false;
    return isPickedFrom(await this.getSettings(), id, getTodayDate());
  }

  private async closeTaskInternal(
    tx: TxContext,
    current: Task,
    status: "completed" | "cancelled",
    completedAt = nowIso(),
  ): Promise<TaskWriteResult> {
    const result = await this.saveTaskInternal(tx, {
      ...current,
      status,
      completedAt: status === "completed" ? completedAt : null,
    });

    if (current.recurringTemplateId) {
      const template = await this.requireRecurringTemplate(current.recurringTemplateId);
      await this.persistRecurringTemplate(
        planTemplateUpdateOnTaskClose(template, current, status, nowIso()),
      );
    }

    return result;
  }

  async completeTask(taskId: string, completedAt = nowIso()): Promise<Task> {
    return this.writeTransaction(async (tx) => {
      const current = await this.requireTask(taskId);
      return (await this.closeTaskInternal(tx, current, "completed", completedAt)).task;
    });
  }

  async cancelTask(taskId: string): Promise<Task> {
    return this.writeTransaction(async (tx) => {
      const current = await this.requireTask(taskId);
      return (await this.closeTaskInternal(tx, current, "cancelled")).task;
    });
  }

  async clearPastRecurrences(taskId: string): Promise<Task> {
    const current = await this.requireTask(taskId);
    return this.saveTask({
      ...current,
      pendingPastRecurrences: 0,
    });
  }

  async generateDailyRelationshipTasks(date: string): Promise<number> {
    return this.writeTransaction(async (tx) => {
      const current = await this.getSettings();
      if (!current.relationshipDrawsEnabled) return 0;
      const plan = buildDailyRelationshipDrawPlan(date, current, await this.getAllTasks());
      for (const input of plan.taskInputs) await this.createTaskInternal(tx, input);
      if (plan.settings !== current) {
        await this.writeSettingsRow(transactionDb(tx), plan.settings);
      }
      return plan.taskInputs.length;
    });
  }

  async reconcileDay(date: string, now?: string): Promise<ReconcileDayResult> {
    return reconcileGtdDay(this, date, now);
  }

  async computeDailyTaskStats(date: string) {
    const [tasks, events] = await Promise.all([this.getAllTasks(), this.getAllEvents()]);
    return buildDailyTaskStats(tasks, events, date);
  }

  async getDailyTaskBreakdown(date: string) {
    const [tasks, events] = await Promise.all([this.getAllTasks(), this.getAllEvents()]);
    return buildDailyTaskBreakdown(tasks, events, date);
  }

  async applyWeeklyCarryover(weekStartDate: string): Promise<number> {
    return this.writeExclusive(async () => {
      // The raw ledger: a voided carryover keeps its dedupe key, so it is not written again.
      const [tasks, events] = await Promise.all([this.getAllTasks(), this.getRawEvents()]);
      const nextEvents = buildCarryoverEvents(tasks, events, weekStartDate);
      await this.persistEvents(nextEvents);
      return nextEvents.length;
    });
  }

  async getPomodoroState() {
    const [sessions, segments] = await Promise.all([
      this.getAllPomodoroSessions(),
      this.getAllPomodoroSegments(),
    ]);
    return buildPomodoroState(sessions, segments);
  }

  async startPomodoro(options: PomodoroStartOptions = {}) {
    return this.writeExclusive(async () => {
      await this.completeExpiredPomodoroSessionsInternal();
      const state = await this.getPomodoroState();

      if (state.activeSession) {
        return state;
      }

      const startedAt = nowIso();
      const { session, segmentsToUpsert } = startSession(state, options, startedAt);

      await this.persistPomodoroSession(session);
      for (const segment of segmentsToUpsert) {
        await this.persistPomodoroSegment(segment);
      }

      return this.getPomodoroState();
    });
  }

  async stopPomodoroSession(sessionId: string, status: "completed" | "cancelled", at = nowIso()) {
    return this.writeExclusive(async () => this.stopPomodoroSessionInternal(sessionId, status, at));
  }

  /**
   * Writer-scoped stop of a Pomodoro session. Callers must already hold the writer
   * slot (via `writeExclusive`) and must not re-enter it from here.
   */
  private async stopPomodoroSessionInternal(
    sessionId: string,
    status: "completed" | "cancelled",
    at = nowIso(),
  ) {
    const session = requirePomodoroSession(await this.getPomodoroSessionById(sessionId), sessionId);

    if (session.status !== "running" && session.status !== "paused") {
      return this.getPomodoroState();
    }

    const openSegments = await this.getOpenPomodoroSegments(sessionId);
    const transition = stopSession(session, openSegments, status, at);
    await this.persistPomodoroSession(transition.session);
    for (const segment of transition.segmentsToUpsert) {
      await this.persistPomodoroSegment(segment);
    }

    return this.getPomodoroState();
  }

  async pausePomodoroSession(sessionId: string, at = nowIso()) {
    return this.writeExclusive(async () => {
      const session = requirePomodoroSession(
        await this.getPomodoroSessionById(sessionId),
        sessionId,
      );

      if (session.status !== "running") {
        return this.getPomodoroState();
      }

      const openSegments = await this.getOpenPomodoroSegments(sessionId);
      const transition = pauseSession(session, openSegments, at);
      await this.persistPomodoroSession(transition.session);
      for (const segment of transition.segmentsToUpsert) {
        await this.persistPomodoroSegment(segment);
      }

      return this.getPomodoroState();
    });
  }

  async resumePomodoroSession(sessionId: string, at = nowIso()) {
    return this.writeExclusive(async () => {
      const session = requirePomodoroSession(
        await this.getPomodoroSessionById(sessionId),
        sessionId,
      );

      if (session.status !== "paused") {
        return this.getPomodoroState();
      }

      const latestSegment =
        session.kind === "focus"
          ? (await this.getAllPomodoroSegments())
              .filter((segment) => segment.sessionId === sessionId)
              .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
              .at(-1)
          : null;
      const transition = resumeSession(session, latestSegment, at);
      await this.persistPomodoroSession(transition.session);
      for (const segment of transition.segmentsToUpsert) {
        await this.persistPomodoroSegment(segment);
      }

      return this.getPomodoroState();
    });
  }

  async completeExpiredPomodoroSessions(now = nowIso()) {
    return this.writeExclusive(async () => this.completeExpiredPomodoroSessionsInternal(now));
  }

  /**
   * Writer-scoped auto-completion of expired Pomodoro sessions. Callers must
   * already hold the writer slot (via `writeExclusive`) and must not re-enter it here.
   */
  private async completeExpiredPomodoroSessionsInternal(now = nowIso()) {
    let sessions = await this.getAllPomodoroSessions();
    const expiredRunningSessions = sessions.filter(
      (session) =>
        session.status === "running" &&
        new Date(session.endsAt).getTime() <= new Date(now).getTime(),
    );

    for (const session of expiredRunningSessions) {
      await this.stopPomodoroSessionInternal(session.id, "completed", session.endsAt);
    }

    sessions = await this.getAllPomodoroSessions();
    for (const sessionId of getPomodoroRunningBreakSessionIdsToAutoCompleteWhenReset(
      sessions,
      now,
    )) {
      await this.stopPomodoroSessionInternal(sessionId, "completed", now);
    }

    return this.getPomodoroState();
  }

  async switchPomodoroTask(
    sessionId: string,
    taskId: string | null,
    title: string | null = null,
    changedAt = nowIso(),
  ) {
    return this.writeExclusive(async () => {
      const session = requirePomodoroSession(
        await this.getPomodoroSessionById(sessionId),
        sessionId,
      );

      if (
        session.kind !== "focus" ||
        (session.status !== "running" && session.status !== "paused")
      ) {
        return this.getPomodoroState();
      }

      const sessionSegments = (await this.getAllPomodoroSegments()).filter(
        (segment) => segment.sessionId === sessionId,
      );
      const transition = switchSessionTask(session, sessionSegments, taskId, title, changedAt);
      if (!transition) {
        return this.getPomodoroState();
      }
      for (const segmentId of transition.segmentIdsToDelete ?? []) {
        await this.deletePomodoroSegment(segmentId);
      }
      for (const segment of transition.segmentsToUpsert) {
        await this.persistPomodoroSegment(segment);
      }
      return this.getPomodoroState();
    });
  }

  async listPomodoroSessions(date: string) {
    return this.listPomodoroSessionsBetween(date, date);
  }

  async listPomodoroSessionsBetween(startDate: string, endDate: string) {
    const [sessions, segments] = await Promise.all([
      this.getAllPomodoroSessions(),
      this.getAllPomodoroSegments(),
    ]);
    return buildPomodoroSessionDetails(
      sessions.filter((session) => session.date >= startDate && session.date <= endDate),
      segments,
    );
  }

  async listPomodoroTaskSummaries(date: string, now = nowIso()) {
    const [sessions, segments, tasks] = await Promise.all([
      this.getAllPomodoroSessions(),
      this.getAllPomodoroSegments(),
      this.getAllTasks(),
    ]);

    return buildPomodoroTaskSummaries(sessions, segments, tasks, date, now);
  }

  async computeDailyPomodoroStats(date: string) {
    const sessions = await this.getAllPomodoroSessions();
    return computeDailyPomodoroStats(sessions, date);
  }

  private async getDb(): Promise<SqliteDatabase> {
    if (!this.dbPromise) {
      logDebug("info", "storage.sqlite", "Ouverture connexion SQLite", this.connectionString);
      this.dbPromise = this.openDb(this.connectionString);
    }

    return this.dbPromise;
  }

  /** Pure decoration over one snapshot read; never reconciles or writes. */
  private async decorateEntries(entries: DailyEntry[]): Promise<DailyEntry[]> {
    if (entries.length === 0) {
      return [];
    }
    const [tasks, events, sessions, healthDays] = await Promise.all([
      this.getAllTasks(),
      this.getAllEvents(),
      this.getAllPomodoroSessions(),
      loadHealthDays(
        {
          // Read like the other decoration sources, outside the writer queue: these values are
          // display-only suggestions, and a daily read must not wait behind a queued write.
          listHealthDailyRecords: (range) => this.getHealthStore().listRecords(range),
          getHealthMergePreferences: () => this.getHealthMergePreferences(),
        },
        entries.map((entry) => entry.date),
      ),
    ]);
    return decorateDailyEntries(entries, { tasks, events, sessions, healthDays });
  }

  private async getAllTasks(): Promise<Task[]> {
    const db = await this.getDb();
    const rows = await db.select<tasksRows.TaskRow[]>(`SELECT ${tasksRows.COLUMNS} FROM gtd_tasks`);
    return rows.map((row) => tasksRows.fromRow(row));
  }

  /** The effective ledger: what every count and view reads. */
  private async getAllEvents(): Promise<TaskEvent[]> {
    return effectiveTaskEvents(await this.getRawEvents());
  }

  private async getRawEvents(): Promise<TaskEvent[]> {
    const db = await this.getDb();
    // Parity with `MemoryRepository.listTaskEvents`: order chronologically by `eventAt` rather
    // than leaving callers to depend on incidental table (insertion) order.
    const rows = await db.select<taskEventsRows.TaskEventRow[]>(
      `SELECT ${taskEventsRows.COLUMNS} FROM gtd_task_events ORDER BY event_at ASC`,
    );
    return rows.map((row) => taskEventsRows.fromRow(row));
  }

  private async getAllPomodoroSessions(): Promise<PomodoroSession[]> {
    const db = await this.getDb();
    const rows = await db.select<pomodoroSessionsRows.PomodoroSessionRow[]>(
      `SELECT ${pomodoroSessionsRows.COLUMNS} FROM pomodoro_sessions`,
    );
    return rows.map((row) => pomodoroSessionsRows.fromRow(row));
  }

  private async getAllPomodoroSegments(): Promise<PomodoroSegment[]> {
    const db = await this.getDb();
    const rows = await db.select<pomodoroSegmentsRows.PomodoroSegmentRow[]>(
      `SELECT ${pomodoroSegmentsRows.COLUMNS} FROM pomodoro_segments`,
    );
    return rows.map((row) => pomodoroSegmentsRows.fromRow(row));
  }

  private async getAllRecurringTemplates(): Promise<RecurringTaskTemplate[]> {
    const db = await this.getDb();
    const rows = await db.select<recurringTemplatesRows.RecurringTemplateRow[]>(
      `SELECT ${recurringTemplatesRows.COLUMNS} FROM recurring_task_templates`,
    );

    return rows.map((row) => recurringTemplatesRows.fromRow(row));
  }

  private async getTaskById(taskId: string): Promise<Task | null> {
    const db = await this.getDb();
    const rows = await db.select<tasksRows.TaskRow[]>(
      `SELECT ${tasksRows.COLUMNS} FROM gtd_tasks
      WHERE id = $1`,
      [taskId],
    );

    return rows[0] ? tasksRows.fromRow(rows[0]) : null;
  }

  private async getProjectById(projectId: string): Promise<Project | null> {
    const db = await this.getDb();
    const rows = await db.select<projectsRows.ProjectRow[]>(
      `SELECT ${projectsRows.COLUMNS} FROM gtd_projects
      WHERE id = $1`,
      [projectId],
    );

    return rows[0] ? projectsRows.fromRow(rows[0]) : null;
  }

  private async getRecurringTemplateById(
    templateId: string,
  ): Promise<RecurringTaskTemplate | null> {
    const db = await this.getDb();
    const rows = await db.select<recurringTemplatesRows.RecurringTemplateRow[]>(
      `SELECT ${recurringTemplatesRows.COLUMNS} FROM recurring_task_templates
      WHERE id = $1`,
      [templateId],
    );

    return rows[0] ? recurringTemplatesRows.fromRow(rows[0]) : null;
  }

  private async getPomodoroSessionById(sessionId: string): Promise<PomodoroSession | null> {
    const db = await this.getDb();
    const rows = await db.select<pomodoroSessionsRows.PomodoroSessionRow[]>(
      `SELECT ${pomodoroSessionsRows.COLUMNS} FROM pomodoro_sessions
      WHERE id = $1`,
      [sessionId],
    );

    return rows[0] ? pomodoroSessionsRows.fromRow(rows[0]) : null;
  }

  private async getOpenPomodoroSegments(sessionId: string): Promise<PomodoroSegment[]> {
    const db = await this.getDb();
    const rows = await db.select<pomodoroSegmentsRows.PomodoroSegmentRow[]>(
      `SELECT ${pomodoroSegmentsRows.COLUMNS} FROM pomodoro_segments
      WHERE session_id = $1 AND ended_at IS NULL
      ORDER BY started_at DESC`,
      [sessionId],
    );

    return rows.map((row) => pomodoroSegmentsRows.fromRow(row));
  }

  private async requireTask(taskId: string): Promise<Task> {
    const task = await this.getTaskById(taskId);
    if (!task) {
      throw new Error(`Task ${taskId} introuvable`);
    }

    return task;
  }

  private async requireRecurringTemplate(templateId: string): Promise<RecurringTaskTemplate> {
    const template = await this.getRecurringTemplateById(templateId);
    if (!template) {
      throw new Error(`Template recurrent ${templateId} introuvable`);
    }

    return template;
  }

  private async findRecurringInstance(templateId: string): Promise<Task | null> {
    const task = await this.getTaskById(`recurring-task:${templateId}`);
    if (!task?.isRecurringInstance || task.recurringTemplateId !== templateId) {
      return null;
    }

    return task;
  }

  private async findActiveRecurringTask(templateId: string): Promise<Task | null> {
    const tasks = await this.getAllTasks();
    return (
      tasks.find(
        (candidate) =>
          candidate.recurringTemplateId === templateId &&
          candidate.isRecurringInstance &&
          candidate.status === "active",
      ) ?? null
    );
  }

  private async persistTask(task: Task, conflict: "update" | "ignore" = "update"): Promise<void> {
    const db = await this.getDb();
    if (conflict === "update") await this.ensureContextsExist(task.contextIds);
    await db.execute(tasksRows.insertSql(conflict), tasksRows.toParams(task));
  }

  private async persistRecurringTemplate(template: RecurringTaskTemplate): Promise<void> {
    const db = await this.getDb();
    await this.ensureContextsExist(template.contextIds);
    await db.execute(
      `INSERT INTO recurring_task_templates (${recurringTemplatesRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        notes = excluded.notes,
        target_bucket = excluded.target_bucket,
        context_ids_json = excluded.context_ids_json,
        project_id = excluded.project_id,
        rule_type = excluded.rule_type,
        daily_interval = excluded.daily_interval,
        weekly_interval = excluded.weekly_interval,
        weekly_days_json = excluded.weekly_days_json,
        monthly_mode = excluded.monthly_mode,
        day_of_month = excluded.day_of_month,
        nth_week = excluded.nth_week,
        weekday = excluded.weekday,
        scheduled_time = excluded.scheduled_time,
        start_date = excluded.start_date,
        status = excluded.status,
        last_generated_for_date = excluded.last_generated_for_date,
        pending_missed_occurrences = excluded.pending_missed_occurrences,
        status_changed_at = excluded.status_changed_at,
        updated_at = excluded.updated_at`,
      recurringTemplatesRows.toParams(template),
    );
  }

  private async persistPomodoroSession(session: PomodoroSession): Promise<void> {
    const db = await this.getDb();
    await db.execute(
      `INSERT INTO pomodoro_sessions (${pomodoroSessionsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        status = excluded.status,
        started_at = excluded.started_at,
        ends_at = excluded.ends_at,
        paused_remaining_ms = excluded.paused_remaining_ms,
        completed_at = excluded.completed_at,
        cancelled_at = excluded.cancelled_at,
        cycle_index = excluded.cycle_index,
        date = excluded.date`,
      pomodoroSessionsRows.toParams(session),
    );
  }

  private async persistPomodoroSegment(segment: PomodoroSegment): Promise<void> {
    const db = await this.getDb();
    await db.execute(
      `INSERT INTO pomodoro_segments (${pomodoroSegmentsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT(id) DO UPDATE SET
        session_id = excluded.session_id,
        task_id = excluded.task_id,
        title = excluded.title,
        started_at = excluded.started_at,
        ended_at = excluded.ended_at`,
      pomodoroSegmentsRows.toParams(segment),
    );
  }

  private async deletePomodoroSegment(segmentId: string): Promise<void> {
    const db = await this.getDb();
    await db.execute("DELETE FROM pomodoro_segments WHERE id = $1", [segmentId]);
  }

  private async deleteTasksByIds(taskIds: string[]): Promise<void> {
    if (taskIds.length === 0) {
      return;
    }

    const db = await this.getDb();
    for (const taskId of taskIds) {
      await db.execute("DELETE FROM gtd_tasks WHERE id = $1", [taskId]);
    }
  }

  /** Returns the ids actually inserted (a dedupe key or id already present is skipped). */
  private async persistEvents(events: TaskEvent[]): Promise<string[]> {
    const db = await this.getDb();
    const inserted: string[] = [];

    for (const event of events) {
      if (event.dedupeKey) {
        const result = await db.execute(
          `INSERT INTO gtd_task_events (${taskEventsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT(dedupe_key) DO NOTHING`,
          taskEventsRows.toParams(event),
        );
        if (result.rowsAffected > 0) {
          inserted.push(event.id);
          continue;
        }
        // The key is taken. If its holder was voided, the same thing done again takes another one.
        const rows = await db.select<taskEventsRows.TaskEventRow[]>(
          `SELECT ${taskEventsRows.COLUMNS} FROM gtd_task_events WHERE task_id = $1`,
          [event.taskId],
        );
        const dedupeKey = freeDedupeKey(event, rows.map(taskEventsRows.fromRow));
        if (dedupeKey === null || dedupeKey === event.dedupeKey) continue;
        const redone = await db.execute(
          `INSERT INTO gtd_task_events (${taskEventsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT(dedupe_key) DO NOTHING`,
          taskEventsRows.toParams({ ...event, dedupeKey }),
        );
        if (redone.rowsAffected > 0) inserted.push(event.id);
        continue;
      }

      const result = await db.execute(
        `INSERT OR IGNORE INTO gtd_task_events (${taskEventsRows.COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        taskEventsRows.toParams(event),
      );
      if (result.rowsAffected > 0) inserted.push(event.id);
    }
    return inserted;
  }

  private async ensureContextsExist(contextIds: string[]): Promise<void> {
    const db = await this.getDb();

    for (const contextId of contextIds) {
      const name = contextId.startsWith("context:")
        ? contextId.slice("context:".length).replace(/-/g, " ")
        : contextId;
      const timestamp = nowIso();
      await db.execute(
        `INSERT INTO gtd_contexts (${contextsRows.COLUMNS})
         VALUES ($1, $2, $3, $4)
         ON CONFLICT(id) DO NOTHING`,
        [contextId, name, timestamp, timestamp],
      );
    }
  }

  // --- Finance (Phase 2) ---------------------------------------------------------------

  async listFinancePeople() {
    return this.getFinanceStore().listPeople();
  }

  async saveFinancePerson(person: import("../../domain/finance").FinancePerson) {
    return this.writeExclusive(() => this.getFinanceStore().savePerson(person));
  }

  async listFinanceAccounts(filters?: import("../../domain/finance").FinanceAccountFilters) {
    return this.getFinanceStore().listAccounts(filters);
  }

  async saveFinanceAccount(account: import("../../domain/finance").FinanceAccount) {
    return this.writeExclusive(() => this.getFinanceStore().saveAccount(account));
  }

  async closeFinanceAccount(id: string) {
    return this.writeExclusive(() => this.getFinanceStore().closeAccount(id));
  }

  async listFinanceCategories(includeArchived?: boolean) {
    return this.getFinanceStore().listCategories(includeArchived);
  }

  async saveFinanceCategory(category: import("../../domain/finance").FinanceCategory) {
    return this.writeExclusive(() => this.getFinanceStore().saveCategory(category));
  }

  async archiveFinanceCategory(id: string, reassignToId: string) {
    return this.writeExclusive(() => this.getFinanceStore().archiveCategory(id, reassignToId));
  }

  async seedFinanceDefaultCategories() {
    return this.writeExclusive(() => this.getFinanceStore().seedDefaultCategories());
  }

  async listFinanceRules() {
    return this.getFinanceStore().listRules();
  }

  async saveFinanceRule(rule: import("../../domain/finance").FinanceRule) {
    return this.writeExclusive(() => this.getFinanceStore().saveRule(rule));
  }

  async deleteFinanceRule(id: string) {
    return this.writeExclusive(() => this.getFinanceStore().deleteRule(id));
  }

  async listFinanceMerchantMemory(
    filters?: import("../../domain/finance").FinanceMerchantMemoryFilters,
  ) {
    return this.getFinanceStore().listMerchantMemory(filters);
  }

  async upsertFinanceMerchantMemory(
    entry: import("../../domain/finance").FinanceMerchantMemoryEntry,
  ) {
    return this.writeExclusive(() => this.getFinanceStore().upsertMerchantMemory(entry));
  }

  async forgetFinanceMerchantMemory(merchantKey: string, accountId: string, sign: -1 | 0 | 1) {
    return this.writeExclusive(() =>
      this.getFinanceStore().forgetMerchantMemory(merchantKey, accountId, sign),
    );
  }

  async listFinanceTransactions(
    filters?: import("../../domain/finance").FinanceTransactionFilters,
  ) {
    return this.getFinanceStore().listTransactions(filters);
  }

  async countFinanceTransactions(
    filters?: import("../../domain/finance").FinanceTransactionFilters,
  ) {
    return this.getFinanceStore().countTransactions(filters);
  }

  async getFinanceTransaction(id: string) {
    return this.getFinanceStore().getTransaction(id);
  }

  async saveFinanceTransaction(txn: import("../../domain/finance").FinanceTransaction) {
    return this.writeExclusive(() => this.getFinanceStore().saveTransaction(txn));
  }

  async setFinanceTransactionCategory(
    input: import("../../domain/finance").SetFinanceTransactionCategoryInput,
  ) {
    return this.writeExclusive(() => this.getFinanceStore().setTransactionCategory(input));
  }

  async bulkUpdateFinanceTransactions(
    ids: string[],
    patch: import("../../domain/finance").BulkUpdateFinanceTransactionsPatch,
  ) {
    return this.writeExclusive(() => this.getFinanceStore().bulkUpdateTransactions(ids, patch));
  }

  async saveFinanceTransactionSplits(
    transactionId: string,
    splits: import("../../domain/finance").FinanceTransactionSplit[],
  ) {
    return this.writeExclusive(() =>
      this.getFinanceStore().saveTransactionSplits(transactionId, splits),
    );
  }

  async listFinanceTransactionSplits(transactionId: string) {
    return this.getFinanceStore().listTransactionSplits(transactionId);
  }

  async setFinanceTransfer(
    pair: import("../../domain/finance").SetFinanceTransferPair | null,
    groupId?: string,
  ) {
    return this.writeExclusive(() => this.getFinanceStore().setTransfer(pair, groupId));
  }

  async clearFinanceTransfer(transactionId: string) {
    return this.writeExclusive(() => this.getFinanceStore().clearTransfer(transactionId));
  }

  async listFinanceImportProfiles() {
    return this.getFinanceStore().listImportProfiles();
  }

  async saveFinanceImportProfile(profile: import("../../domain/finance").FinanceImportProfile) {
    return this.writeExclusive(() => this.getFinanceStore().saveImportProfile(profile));
  }

  async findFinanceImportProfileBySignature(signature: string) {
    return this.getFinanceStore().findImportProfileBySignature(signature);
  }

  async importFinanceTransactions(input: import("../../domain/finance").FinanceImportRequest) {
    return this.writeExclusive(() => this.getFinanceStore().importTransactions(input));
  }

  async listFinanceImportBatches(limit?: number) {
    return this.getFinanceStore().listImportBatches(limit);
  }

  async undoFinanceImportBatch(batchId: string) {
    return this.writeExclusive(() => this.getFinanceStore().undoImportBatch(batchId));
  }

  async deleteFinanceTransactionsBeforeOpeningDate(accountId: string) {
    return this.writeExclusive(() =>
      this.getFinanceStore().deleteTransactionsBeforeOpeningDate(accountId),
    );
  }

  async listFinanceCategorySuggestions(
    status?: import("../../domain/finance").FinanceCategorySuggestion["status"],
    limit?: number,
  ) {
    return this.getFinanceStore().listCategorySuggestions(status, limit);
  }

  async saveFinanceCategorySuggestions(
    suggestions: import("../../domain/finance").FinanceCategorySuggestion[],
  ) {
    return this.writeExclusive(() => this.getFinanceStore().saveCategorySuggestions(suggestions));
  }

  async decideFinanceCategorySuggestion(
    id: string,
    decision: import("../../domain/finance").DecideFinanceCategorySuggestionInput,
  ) {
    return this.writeExclusive(() => this.getFinanceStore().decideCategorySuggestion(id, decision));
  }

  // --- Finance (Phase 4) ----------------------------------------------------------------

  async reclassifyFinancePending() {
    return this.writeExclusive(() => this.getFinanceStore().reclassifyPending());
  }

  async revertFinanceCategoryBackfill(
    entries: import("../../domain/finance").FinanceCategoryBackfillEntry[],
  ) {
    return this.writeExclusive(() => this.getFinanceStore().revertCategoryBackfill(entries));
  }

  // --- Finance (Phase 5 — Budget) -------------------------------------------------------

  async getFinanceBudgetMonth(monthKey: string) {
    return this.getFinanceStore().getBudgetMonth(monthKey);
  }

  async setFinanceBudgetAssignment(monthKey: string, categoryId: string, assignedMinor: number) {
    return this.writeExclusive(() =>
      this.getFinanceStore().setBudgetAssignment(monthKey, categoryId, assignedMinor),
    );
  }

  async setFinanceCategoryOverspendPolicy(
    monthKey: string,
    categoryId: string,
    policy: import("../../domain/finance").FinanceOverspendPolicy,
  ) {
    return this.writeExclusive(() =>
      this.getFinanceStore().setCategoryOverspendPolicy(monthKey, categoryId, policy),
    );
  }

  async computeFinanceBudgetState(monthKey: string, baseCurrency: string) {
    return this.getFinanceStore().computeBudgetState(monthKey, baseCurrency);
  }

  async applyFinanceCoverOverspending(
    monthKey: string,
    baseCurrency: string,
    fromCategoryId: string,
    toCategoryId: string,
  ) {
    return this.writeExclusive(() =>
      this.getFinanceStore().applyCoverOverspending(
        monthKey,
        baseCurrency,
        fromCategoryId,
        toCategoryId,
      ),
    );
  }

  async computeFinanceCoverOverspending(
    monthKey: string,
    baseCurrency: string,
    fromCategoryId: string,
    toCategoryId: string,
  ) {
    return this.getFinanceStore().computeCoverOverspending(
      monthKey,
      baseCurrency,
      fromCategoryId,
      toCategoryId,
    );
  }

  async setFinanceBudgetMonthClosed(monthKey: string, closed: boolean) {
    return this.writeExclusive(() => this.getFinanceStore().setBudgetMonthClosed(monthKey, closed));
  }

  async setFinanceBudgetReadyToAssignNote(monthKey: string, note: string | null) {
    return this.writeExclusive(() =>
      this.getFinanceStore().setBudgetReadyToAssignNote(monthKey, note),
    );
  }

  // --- Finance (Phase 6 — Tracking, reports, recurring, net worth) ---------------------

  async computeFinanceNetWorth(asOfDate: string) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computeNetWorth(asOfDate, settings.financeBaseCurrency);
  }

  async listFinanceNetWorthHistory() {
    const settings = await this.getSettings();
    return this.getFinanceStore().listNetWorthHistory(settings.financeBaseCurrency);
  }

  async computeFinanceCashFlow(monthKey: string) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computeCashFlow(monthKey, settings.financeBaseCurrency);
  }

  async computeFinanceCategorySpend(
    range: import("../../domain/finance/reports").FinanceDateRange,
    groupBy: import("../../domain/finance/reports").FinanceReportGroupBy,
  ) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computeCategorySpend(
      range,
      groupBy,
      settings.financeBaseCurrency,
    );
  }

  async listFinanceCategorySpendDrilldown(
    range: import("../../domain/finance/reports").FinanceDateRange,
    groupBy: import("../../domain/finance/reports").FinanceReportGroupBy,
    key: string,
  ) {
    const settings = await this.getSettings();
    return this.getFinanceStore().listCategorySpendDrilldown(
      range,
      groupBy,
      key,
      settings.financeBaseCurrency,
    );
  }

  async computeFinanceMerchantSpend(
    range: import("../../domain/finance/reports").FinanceDateRange,
    limit: number,
  ) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computeMerchantSpend(range, limit, settings.financeBaseCurrency);
  }

  async computeFinancePersonSpend(range: import("../../domain/finance/reports").FinanceDateRange) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computePersonSpend(range, settings.financeBaseCurrency);
  }

  async computeFinanceTrend(
    range: import("../../domain/finance/reports").FinanceDateRange,
    granularity: import("../../domain/finance/reports").FinanceTrendGranularity,
  ) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computeTrend(range, granularity, settings.financeBaseCurrency);
  }

  async computeFinanceMonthOverMonth(
    currentRange: import("../../domain/finance/reports").FinanceDateRange,
    previousRange: import("../../domain/finance/reports").FinanceDateRange,
    groupBy: import("../../domain/finance/reports").FinanceReportGroupBy,
  ) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computeMonthOverMonth(
      currentRange,
      previousRange,
      groupBy,
      settings.financeBaseCurrency,
    );
  }

  async listFinanceRecurringSeries(
    status?: import("../../domain/finance").FinanceRecurringSeries["status"],
  ) {
    return this.getFinanceStore().listRecurringSeries(status);
  }

  async saveFinanceRecurringSeries(series: import("../../domain/finance").FinanceRecurringSeries) {
    return this.writeExclusive(() => this.getFinanceStore().saveRecurringSeries(series));
  }

  async detectFinanceRecurringSeries() {
    return this.writeExclusive(() => this.getFinanceStore().detectRecurringSeries(getTodayDate()));
  }

  async snapshotFinanceAccountBalances(asOfDate: string) {
    return this.writeExclusive(() => this.getFinanceStore().snapshotAccountBalances(asOfDate));
  }

  async applyFinanceStatementBalance(
    input: import("../../domain/finance").ApplyFinanceStatementBalanceInput,
  ) {
    return this.writeExclusive(() => this.getFinanceStore().applyStatementBalance(input));
  }

  async listFinanceAccountBalanceSnapshots(accountId: string) {
    return this.getFinanceStore().listAccountBalanceSnapshots(accountId);
  }

  async listFinanceLatestTransactionDates() {
    return this.getFinanceStore().listLatestTransactionDates();
  }

  // --- Finance (Phase 7 — Forecasting and proactive alerts) -----------------------------

  async buildFinanceSnapshot(asOfDate: string) {
    const settings = await this.getSettings();
    return this.getFinanceStore().buildSnapshot(
      asOfDate,
      settings.financeSafetyBufferMinor,
      settings.financeBaseCurrency,
    );
  }

  async computeFinanceForecast(asOfDate: string) {
    const settings = await this.getSettings();
    return this.getFinanceStore().computeForecast(
      asOfDate,
      settings.financeSafetyBufferMinor,
      settings.financeBaseCurrency,
    );
  }

  async listNotifiedFinanceAlertKeys(onDate: string) {
    return this.getFinanceStore().listNotifiedFinanceAlertKeys(onDate);
  }

  async recordFinanceAlertNotifications(onDate: string, alertKeys: string[]) {
    return this.writeExclusive(() =>
      this.getFinanceStore().recordFinanceAlertNotifications(onDate, alertKeys),
    );
  }

  // --- Finance (Phase 8 — AI categorization) --------------------------------------------

  async listFinanceUnknownMerchants(limit?: number) {
    return this.getFinanceStore().listUnknownMerchants(limit);
  }

  async applyFinanceCategorizationResults(
    input: import("../../domain/finance").ApplyFinanceCategorizationResultsInput,
  ) {
    return this.writeExclusive(() => this.getFinanceStore().applyCategorizationResults(input));
  }

  // --- Calendar sync (Phase 0) -----------------------------------------------------------

  async getCalendarSyncSettings(): Promise<CalendarSyncSettings> {
    return this.getCalendarSyncStore().getSettings();
  }

  // Public mutators go through the single writer so they cannot interleave with (and be
  // rolled back by) another transaction on the shared connection. Promotion capture runs
  // inside its own transaction and reaches the store directly, never these methods.
  async saveCalendarSyncSettings(settings: CalendarSyncSettings): Promise<CalendarSyncSettings> {
    // Transaction: an identity change updates the settings row and clears links atomically.
    return this.writeTransaction(() => this.getCalendarSyncStore().saveSettings(settings));
  }

  async listCalendarSyncLinks(): Promise<CalendarSyncLink[]> {
    return this.getCalendarSyncStore().listLinks();
  }

  async getCalendarSyncLink(
    taskId: string,
    occurrenceKey: string,
  ): Promise<CalendarSyncLink | null> {
    return this.getCalendarSyncStore().getLink(taskId, occurrenceKey);
  }

  async saveCalendarSyncLink(link: CalendarSyncLink): Promise<CalendarSyncLink> {
    return this.writeExclusive(() => this.getCalendarSyncStore().saveLink(link));
  }

  async deleteCalendarSyncLink(taskId: string, occurrenceKey: string): Promise<void> {
    await this.writeExclusive(() => this.getCalendarSyncStore().deleteLink(taskId, occurrenceKey));
  }

  async detachCalendarSyncLink(
    taskId: string,
    occurrenceKey: string,
    reason: CalendarSyncDetachReason,
  ): Promise<void> {
    await this.writeExclusive(() =>
      this.getCalendarSyncStore().detachLink(taskId, occurrenceKey, reason, nowIso()),
    );
  }

  async clearCalendarSyncLinks(): Promise<void> {
    await this.writeExclusive(() => this.getCalendarSyncStore().clearLinks());
  }

  async listTimeEntries(range: { from: string; to: string }): Promise<TimeEntry[]> {
    // Behind writers: a read must not see a confirmation half written.
    const snapshot = { ...range };
    return this.writeQueue.runBehindWriters(() =>
      this.getTimeAllocationStore().listEntries(snapshot),
    );
  }

  async confirmTimeEntries(drafts: readonly TimeEntryDraft[]): Promise<TimeEntry[]> {
    const snapshot = structuredClone([...drafts]);
    return this.writeTransaction(() => this.getTimeAllocationStore().confirmEntries(snapshot));
  }

  async deleteTimeEntry(id: string): Promise<void> {
    await this.writeExclusive(() => this.getTimeAllocationStore().deleteEntry(id));
  }

  async deleteTimeEntryBatch(batchId: string): Promise<number> {
    return this.writeExclusive(() => this.getTimeAllocationStore().deleteBatch(batchId));
  }

  async purgeTimeEntryEvidence(beforeDate: string): Promise<number> {
    return this.writeExclusive(() => this.getTimeAllocationStore().purgeEvidence(beforeDate));
  }

  async listTimeAllocationRules(): Promise<TimeAllocationRule[]> {
    return this.writeQueue.runBehindWriters(() => this.getTimeAllocationStore().listRules());
  }

  async saveTimeAllocationRule(input: TimeAllocationRuleInput): Promise<TimeAllocationRule> {
    const snapshot = { ...input };
    return this.writeTransaction(() => this.getTimeAllocationStore().saveRule(snapshot));
  }

  async deleteTimeAllocationRule(id: string): Promise<void> {
    await this.writeExclusive(() => this.getTimeAllocationStore().deleteRule(id));
  }

  async listHealthDailyRecords(range: {
    from: string;
    to: string;
    source?: HealthSource;
  }): Promise<HealthDailyRecord[]> {
    // Through the writer queue (not just `writeExclusive`, which also flushes capture marks): the
    // native adapter shares one connection, so an unqueued read could observe the half-applied
    // rows of an open batch transaction that later rolls back.
    // `runBehindWriters`: waiting out a slow but healthy write (import, backup) is not a deadlock.
    const snapshot = { ...range };
    return this.writeQueue.runBehindWriters(() => this.getHealthStore().listRecords(snapshot));
  }

  async upsertHealthDailyRecords(records: readonly HealthDailyRecord[]): Promise<void> {
    // Validate before queueing so a bad batch rejects without touching the writer slot, and keep
    // the normalized copies: the queued writer must not re-read the caller's (mutable) array.
    const snapshot = normalizeHealthDailyRecords(records);
    await this.writeTransaction(() => this.getHealthStore().upsertRecords(snapshot));
  }

  async deleteHealthDailyRecords(source: HealthSource): Promise<void> {
    await this.writeExclusive(() => this.getHealthStore().deleteRecords(source));
  }

  async getHealthConnection(source: HealthSource): Promise<HealthConnection> {
    return this.getHealthStore().getConnection(source);
  }

  async listHealthConnections(): Promise<HealthConnection[]> {
    return this.getHealthStore().listConnections();
  }

  async saveHealthConnection(connection: HealthConnection): Promise<HealthConnection> {
    return this.writeExclusive(() => this.getHealthStore().saveConnection(connection));
  }

  async getHealthMergePreferences(): Promise<HealthMergePreferences> {
    return normalizeHealthMergePreferences((await this.getSettings()).healthMergePreferences);
  }

  async saveHealthMergePreferences(
    preferences: HealthMergePreferences,
  ): Promise<HealthMergePreferences> {
    const normalized = normalizeHealthMergePreferences(preferences);
    await this.updateSettings((current) => ({ ...current, healthMergePreferences: normalized }));
    return normalized;
  }

  // --- Multi-device sync (foundation: identity and status only) -------------------------

  async getSyncStatus(): Promise<SyncStatus> {
    const db = await this.getDb();
    const identity = await db.select<SyncIdentityRow[]>(
      "SELECT device_id, device_name, change_counter, last_publish_counter, first_merge_backup_path FROM sync_identity WHERE id = 1",
    );
    const peers = await db.select<SyncPeerRow[]>(
      `SELECT peer_id, peer_name, last_manifest_json, last_synced_at, last_applied_sha_by_domain
      FROM sync_peers ORDER BY peer_name, peer_id`,
    );
    // Zero extra queries while capture was never enabled.
    const backfill = this.captureEnabled ? await readBackfillRow(db) : null;
    return buildSupportedSyncStatus(identity[0] ?? null, peers, this.captureEnabled, {
      complete: isBackfillComplete(backfill),
      progress: progressOf(backfill),
    });
  }

  async ensureSyncIdentity(input: {
    deviceId: string;
    deviceName: string;
  }): Promise<SyncIdentityResult> {
    // Validate before queueing so garbage never takes a writer slot.
    const deviceId = assertValidDeviceId(input?.deviceId);
    const deviceName = normalizeDeviceName(input?.deviceName);
    return this.writeTransaction((tx) =>
      this.ensureSyncIdentityInternal(tx, { deviceId, deviceName }),
    );
  }

  /**
   * Must run inside a `writeTransaction`; never re-enters the writer queue. The device-id file is
   * the authority for `deviceId`: a stored row with another id came from a restored or cloned
   * database, so only `device_id` (and a non-empty, different name) is rewritten. Clock state and
   * counters are kept, so clocks issued from this database stay monotonic.
   */
  private async ensureSyncIdentityInternal(
    tx: TxContext,
    input: { deviceId: string; deviceName: string },
  ): Promise<SyncIdentityResult> {
    const db = transactionDb(tx);
    const rows = await db.select<{ device_id: string; device_name: string }[]>(
      "SELECT device_id, device_name FROM sync_identity WHERE id = 1",
    );
    const existing = rows[0];

    if (!existing) {
      if (input.deviceName.length === 0) {
        throw new Error("Invalid device name: required to create the sync identity");
      }
      await db.execute(
        "INSERT INTO sync_identity (id, device_id, device_name) VALUES (1, $1, $2)",
        [input.deviceId, input.deviceName],
      );
      return {
        deviceId: input.deviceId,
        deviceName: input.deviceName,
        created: true,
        repaired: false,
      };
    }

    const repaired = existing.device_id !== input.deviceId;
    const nextName =
      input.deviceName.length > 0 && input.deviceName !== existing.device_name
        ? input.deviceName
        : existing.device_name;
    if (repaired || nextName !== existing.device_name) {
      await db.execute("UPDATE sync_identity SET device_id = $1, device_name = $2 WHERE id = 1", [
        input.deviceId,
        nextName,
      ]);
    }
    return { deviceId: input.deviceId, deviceName: nextName, created: false, repaired };
  }

  async enableSyncCapture(options: SyncBackfillOptions = {}): Promise<SyncCaptureEnableResult> {
    // Validate before queueing so garbage never takes a writer slot.
    const limits = resolveBackfillLimits(options.limits);
    // A short first slot for the whole install, including the flag flip, so no queued write can run
    // after the triggers exist but before the stamper is switched on. The backfill is NOT part of it.
    const installed = await this.writeQueue.run(async () => {
      const db = await this.getDb();
      const result = await runSqliteTransaction(
        db,
        (tx) => this.installSyncCaptureInternal(tx),
        (rollbackError) => {
          logDebug("error", "storage.sqlite", "Echec ROLLBACK (ignore)", rollbackError);
        },
      );
      this.captureEnabled = true;
      return result;
    });
    const first = await this.continueSyncCaptureBackfill({ limits, maxChunks: 1 });
    return {
      installed,
      backfilled: first.stamped,
      backfillComplete: first.complete,
      remaining: first.remaining,
      maxChunkStatements: first.maxChunkStatements,
    };
  }

  async uninstallSyncChangeTracking(): Promise<void> {
    await this.writeQueue.run(async () => {
      const db = await this.getDb();
      await runSqliteTransaction(
        db,
        async (tx) => {
          await disableSyncCapture(transactionDb(tx));
        },
        (rollbackError) => {
          logDebug("error", "storage.sqlite", "Echec ROLLBACK (ignore)", rollbackError);
        },
      );
      this.captureEnabled = false;
    });
  }

  async listSyncConflicts(): Promise<SyncConflict[]> {
    return this.writeQueue.run(async () => {
      const db = await this.getDb();
      const allowedDomains = domainsReadable(await readStoredProfile(db));
      const rows = await db.select<
        {
          id: string;
          entity_type: string;
          entity_id: string;
          kind: string;
          local_json: string;
          remote_json: string;
          detected_at: string;
          resolved_at: string | null;
          resolution: string | null;
        }[]
      >(
        "SELECT id, entity_type, entity_id, kind, local_json, remote_json, detected_at, resolved_at, resolution FROM sync_conflicts ORDER BY detected_at DESC, id",
      );
      return rows
        .filter((row) => {
          try {
            return allowedDomains.includes(
              publishDomainOfEntityType(row.entity_type, row.entity_id),
            );
          } catch {
            return false;
          }
        })
        .map((row) => ({
          id: row.id,
          entityType: row.entity_type,
          entityId: row.entity_id,
          kind: row.kind,
          local: JSON.parse(row.local_json),
          remote: JSON.parse(row.remote_json),
          detectedAt: row.detected_at,
          resolvedAt: row.resolved_at,
          resolution: row.resolution,
        }));
    });
  }

  async resolveSyncConflict(id: string, resolution: SyncConflictResolution): Promise<void> {
    await this.writeTransaction(async (tx) => {
      if (!this.captureEnabled)
        throw new SyncApplyError("capture_disabled", "Change capture is not enabled");
      const db = transactionDb(tx);
      await assertBackfillComplete(db);
      await resolveConflict(db, id, resolution, this.now());
    });
  }

  /**
   * Must run inside a write transaction; never re-enters the writer queue. Installs (or repairs)
   * the capture triggers and starts a backfill pass, or keeps the one that is running. Returns
   * whether the trigger set was installed by this call. No row is scanned here.
   */
  private async installSyncCaptureInternal(tx: TxContext): Promise<boolean> {
    const db = transactionDb(tx);
    const identity = await db.select<{ id: number }[]>("SELECT id FROM sync_identity WHERE id = 1");
    if (identity.length === 0) {
      throw new Error(
        "Cannot enable change capture: the sync identity has not been created (call ensureSyncIdentity first)",
      );
    }
    const ensured = await ensureSyncCapture(db);
    const installed = ensured.state === "disabled" || ensured.state === "reinstalled";
    if (ensured.state === "disabled") {
      await installSyncCapture(db);
    }
    await startOrResumeBackfill(db, new Date(this.now()).toISOString());
    return installed;
  }

  async continueSyncCaptureBackfill(
    options: SyncBackfillContinueOptions = {},
  ): Promise<SyncBackfillOutcome> {
    const limits = resolveBackfillLimits(options.limits);
    const maxChunks = options.maxChunks ?? 1;
    if (!Number.isInteger(maxChunks) || maxChunks < 1) {
      throw new Error("Invalid maxChunks: expected a positive integer");
    }
    if (!this.captureEnabled) {
      throw new Error(
        "Cannot continue the capture backfill: change capture is not enabled (call enableSyncCapture first)",
      );
    }
    const startedAt = this.now();
    const outcome: SyncBackfillOutcome = {
      complete: false,
      chunks: 0,
      stamped: 0,
      scanned: 0,
      maxChunkStatements: 0,
      remaining: 0,
      cursor: null,
      progress: null,
    };
    while (outcome.chunks < maxChunks) {
      // One writer slot per chunk. The queue is FIFO: a write queued while a chunk runs is served
      // before the next chunk, which only joins the queue after this one has finished.
      const chunk = await this.writeTransaction((tx) => {
        if (!this.captureEnabled) throw new Error("Change capture was uninstalled during backfill");
        return runBackfillChunk(transactionDb(tx), this.now(), limits);
      });
      if (chunk.ran) outcome.chunks += 1;
      outcome.stamped += chunk.stamped;
      outcome.scanned += chunk.scanned;
      outcome.maxChunkStatements = Math.max(outcome.maxChunkStatements, chunk.statements);
      outcome.remaining = chunk.remaining;
      outcome.cursor = chunk.cursor;
      outcome.progress = chunk.progress;
      outcome.complete = chunk.complete;
      if (chunk.complete) break;
      if (options.deadlineMs !== undefined && this.now() - startedAt >= options.deadlineMs) break;
    }
    return outcome;
  }

  /** The settings reader / writer the sync read and apply paths share with the normal settings path. */
  private syncSettingsAccess(): SyncSettingsAccess {
    return {
      read: (db) => this.readSettingsRow(db),
      write: (db, settings) => this.writeSettingsRow(db, settings),
    };
  }

  async listSyncChanges(domain: SyncDomain): Promise<SyncChangeSet> {
    if (!(SYNC_DOMAINS as readonly string[]).includes(domain)) {
      throw new Error(`Unknown sync domain "${String(domain)}"`);
    }
    // The writer slot is what makes this a consistent read: no write transaction can interleave
    // between the SELECTs below. Nothing is written.
    return this.writeQueue.run(async () => {
      const db = await this.getDb();
      // Entities without clocks would be silently left out of the bundle.
      if (this.captureEnabled) await assertBackfillComplete(db);
      return readChangeSet(db, domain, this.syncSettingsAccess());
    });
  }

  async applySyncBundle(
    domain: SyncDomain,
    changeSet: SyncChangeSet,
    options: SyncApplyOptions = {},
  ): Promise<SyncApplyResult> {
    // Everything that needs no database is decided before a writer slot is taken.
    const prepared = prepareApply(domain, changeSet, this.now());
    if (!this.captureEnabled) {
      throw new SyncApplyError(
        "capture_disabled",
        "Change capture is not enabled on this device (call enableSyncCapture first): without it a local edit could not be told apart from a remote one",
      );
    }
    // One transaction, internal helpers only: re-entering the writer queue from inside it would
    // deadlock. Any error rolls back every row, meta, snapshot, conflict and the `applying` flag.
    return this.writeTransaction(async (tx) => {
      if (!this.captureEnabled) {
        throw new SyncApplyError("capture_disabled", "Change capture was uninstalled before apply");
      }
      if (
        options.requireEmptyDatabase &&
        !isVerifiedEmptyDatabase(await inspectProfileData(transactionDb(tx)))
      ) {
        throw new SyncApplyError(
          "join_database_not_empty",
          "The database changed before the join; a safety backup is required",
        );
      }
      // Layer 3 of the work-profile isolation: the PERSISTED profile (never a parameter of the call)
      // decides what may be applied here, whatever the engine passed in. Refused before anything is
      // read or written.
      assertChangeSetAllowedForProfile(prepared, await readStoredProfile(transactionDb(tx)));
      // Checked inside the transaction, against the stored state: a peer's rows must not be merged
      // while some local entities still lack the clocks and snapshots the merge compares against.
      await assertBackfillComplete(transactionDb(tx));
      return applyChangeSet(transactionDb(tx), prepared, {
        nowMs: this.now(),
        settings: this.syncSettingsAccess(),
        republish: options.republish === true,
      });
    });
  }

  async inspectSyncProfileData(
    options: InspectProfileDataOptions = {},
  ): Promise<ProfileDataInspection> {
    // A writer slot, like the other sync reads: no transaction is half-way through while it counts.
    return this.writeQueue.run(async () => inspectProfileData(await this.getDb(), options));
  }

  async recordSyncPeerApplied(input: SyncPeerAppliedInput): Promise<void> {
    // Validate before queueing so garbage never takes a writer slot.
    const peer = normalizePeerApplied(input);
    await this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);
      const stored = await db.select<{ last_applied_sha_by_domain: string }[]>(
        "SELECT last_applied_sha_by_domain FROM sync_peers WHERE peer_id = $1",
        [peer.peerId],
      );
      const shas = mergeAppliedShas(
        stored[0]?.last_applied_sha_by_domain ?? null,
        peer.appliedShaByDomain,
      );
      await db.execute(
        `INSERT INTO sync_peers
           (peer_id, peer_name, last_manifest_json, last_synced_at, last_applied_sha_by_domain)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT(peer_id) DO UPDATE SET
           peer_name = excluded.peer_name,
           last_manifest_json = excluded.last_manifest_json,
           last_synced_at = COALESCE(excluded.last_synced_at, sync_peers.last_synced_at),
           last_applied_sha_by_domain = excluded.last_applied_sha_by_domain`,
        [peer.peerId, peer.peerName, peer.manifestJson, peer.syncedAt, JSON.stringify(shas)],
      );
    });
  }

  async readSyncPublishCounters(): Promise<SyncPublishCounters | null> {
    // A writer slot: any transaction in flight has committed or rolled back before this runs.
    return this.writeQueue.run(async () => {
      const rows = await (await this.getDb()).select<Record<string, unknown>[]>(
        `SELECT change_counter, last_publish_counter, ${DOMAIN_COUNTER_SELECT} FROM sync_identity WHERE id = 1`,
      );
      const row = rows[0];
      return row
        ? {
            changeCounter: toCounter(row.change_counter),
            lastPublishCounter: toCounter(row.last_publish_counter),
            domainChangedAt: domainCountersFromRow(row),
          }
        : null;
    });
  }

  async readSyncSnapshot(domain: SyncDomain): Promise<SyncSnapshot> {
    if (!(SYNC_DOMAINS as readonly string[]).includes(domain)) {
      throw new Error(`Unknown sync domain "${String(domain)}"`);
    }
    // One writer slot for both reads: the counter is the committed one, and the change set covers it.
    return this.writeQueue.run(async () => {
      const db = await this.getDb();
      // The stored state, read in the same slot as the change set: a status read taken earlier (or
      // inside a chunk that has not committed yet) must not stand in for it, or a chunk that rolls
      // back after the check would publish a bundle without the entities it did not stamp.
      if (this.captureEnabled) await assertBackfillComplete(db);
      const changeSet = await readChangeSet(db, domain, this.syncSettingsAccess());
      const rows = await db.select<{ change_counter: number }[]>(
        "SELECT change_counter FROM sync_identity WHERE id = 1",
      );
      return { changeSet, changeCounter: toCounter(rows[0]?.change_counter) };
    });
  }

  async queueSyncRepublish(): Promise<void> {
    await this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);
      const identity = await db.select<{ id: number }[]>(
        "SELECT id FROM sync_identity WHERE id = 1",
      );
      if (identity.length === 0) {
        throw new Error(
          "Cannot queue a republish: the sync identity has not been created (call ensureSyncIdentity first)",
        );
      }
      // The whole state is pending again: every domain is rebuilt on the next publish.
      await db.execute(bumpChangeCounterSql(SYNC_DOMAINS, "1"));
    });
  }

  async recordSyncFirstMergeBackup(path: string): Promise<void> {
    if (typeof path !== "string" || path.trim() === "") {
      throw new Error("Invalid first-merge backup path: expected a non-empty string");
    }
    await this.writeTransaction(async (tx) => {
      const result = await transactionDb(tx).execute(
        "UPDATE sync_identity SET first_merge_backup_path = $1 WHERE id = 1",
        [path],
      );
      if (result.rowsAffected !== 1) {
        throw new Error(
          "Cannot record the first-merge backup: the sync identity has not been created (call ensureSyncIdentity first)",
        );
      }
    });
  }

  async markSyncPublished(changeCounterAtRead: number): Promise<SyncPublishMark> {
    // Validate before queueing, like the other sync writers.
    nextPublishCounter(changeCounterAtRead, Number.MAX_SAFE_INTEGER, -1);
    return this.writeTransaction(async (tx) => {
      const db = transactionDb(tx);
      const rows = await db.select<{ change_counter: number; last_publish_counter: number }[]>(
        "SELECT change_counter, last_publish_counter FROM sync_identity WHERE id = 1",
      );
      const row = rows[0];
      if (!row) {
        throw new Error(
          "Cannot mark changes as published: the sync identity has not been created (call ensureSyncIdentity first)",
        );
      }
      const last = toCounter(row.last_publish_counter);
      const next = nextPublishCounter(changeCounterAtRead, toCounter(row.change_counter), last);
      if (next === null) {
        return { lastPublishCounter: last, advanced: false };
      }
      // Guarded on the value just read: the slot is exclusive, this is the second line of defence.
      const result = await db.execute(
        `UPDATE sync_identity SET last_publish_counter = $1
         WHERE id = 1 AND last_publish_counter = $2 AND change_counter >= $1`,
        [next, last],
      );
      return result.rowsAffected === 1
        ? { lastPublishCounter: next, advanced: true }
        : { lastPublishCounter: last, advanced: false };
    });
  }
}
