import { isPickedFrom } from "../../domain/priorities";
import { normalizeEstimate } from "../../domain/task-estimate";
import { AssistantMemoryStore } from "./assistant-memory-store";
import { createSerialQueue } from "../serial-queue";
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
import {
  buildAnnualGoalSnapshots,
  cloneAnnualGoal,
  updateAnnualGoalEvaluation,
  createEmptyAnnualGoal,
} from "../../domain/annual-goals";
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
import { normalizeHealthMergePreferences } from "../../domain/health";
import { createWeeklyCommitment } from "../../domain/commitments";
import { cloneEntry, createEmptyDailyEntry, normalizePrinciples } from "../../domain/daily-entry";
import { mergeObjectiveSecondsPayload } from "../../domain/rescuetime-goals";
import { journalPeriodOverlaps } from "../../domain/journal-feed";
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
  AiProviderUsage,
  AiUsageTotals,
  AnnualGoal,
  AppSettings,
  CatalogVerse,
  CreateTaskInput,
  DailyEntry,
  DailyTaskStats,
  GtdImportSummary,
  AiTrial,
  WeeklyCommitment,
  WeeklyCommitmentPatch,
  MidWeekDecisions,
  MidWeekDecisionsSaveInput,
  MonthlyReview,
  PomodoroSegment,
  PomodoroSession,
  PomodoroState,
  Project,
  ProjectFilters,
  RecurringEditScope,
  RecurringTaskChanges,
  RecurringTaskTemplate,
  RecurringTemplateFilters,
  RescueTimeSnapshotCacheEntry,
  RescueTimeSnapshotCacheKind,
  Task,
  TaskContext,
  TaskEvent,
  TaskEventFilters,
  TaskFilters,
  WeeklyObjective,
  WeeklyObjectiveResult,
  WeeklyReview,
} from "../../domain/types";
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
} from "../../domain/weekly-review";
import { monthKeyToLocalRange } from "../ai/analytics/month-range";
import { getTodayDate } from "../date";
import { reconcileGtdDay, type ReconcileDayResult } from "../gtd/reconcile";
import { decorateDailyEntries } from "./decorate-entries";
import { loadHealthDays, loadWeightTrend } from "./health-days";
import { addCustomVerse } from "../pastor/custom-verse";
import {
  buildCarryoverEvents,
  buildDailyTaskBreakdown,
  buildDailyTaskStats,
  buildLifecycleEvents,
  buildVoidEvents,
  cloneContexts,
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
import {
  adjustPlannedFieldsForSave,
  assertPlannedProjectActive,
  assertPlannedTaskActionable,
  reconcileProjectPlannedTasks,
  swapPlannedOrder,
} from "../gtd/planned";
import { calendarOccurrenceKeyFor } from "../calendar/eligibility";
import {
  buildCalendarSyncCaptureLink,
  isCalendarSyncCaptureActive,
  promoteDueScheduledTasks as selectDueScheduledPromotions,
} from "../gtd/scheduled";
import { applyScheduleChange } from "../gtd/schedule";
import { buildContextId, cloneProject, cloneTask, createEntityId, nowIso } from "../gtd/shared";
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
import type {
  SyncBackfillContinueOptions,
  SyncBackfillOptions,
  SyncBackfillOutcome,
  SyncCaptureEnableResult,
} from "../sync/backfill-state";
import type { SyncApplyOptions, SyncApplyResult, SyncChangeSet } from "../sync/change-set";
import type { SyncConflict, SyncConflictResolution } from "../sync/conflicts";
import type { ProfileDataInspection } from "../sync/profile-data";
import type { InspectProfileDataOptions } from "../sync/profile-data-sql";
import type { SyncDomain } from "../sync/registry";
import {
  SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE,
  type SyncPeerAppliedInput,
  type SyncPublishCounters,
  type SyncPublishMark,
  type SyncSnapshot,
  type SyncStatus,
} from "../sync/status";
import type { AppRepository, BackupOptions, PomodoroStartOptions, StorageInfo } from "./repository";
import { CalendarSyncMemoryStore } from "./calendar-sync-memory-store";
import { HealthMemoryStore } from "./health-memory-store";
import { TimeAllocationMemoryStore } from "./time-allocation-memory-store";
import { FinanceMemoryStore } from "./finance-memory-store";
import { aiProviderOfModel, buildAiUsageTotals } from "../ai/analytics/cost";

export class MemoryRepository implements AppRepository {
  private assistantStore = new AssistantMemoryStore();
  private assistantQueue = createSerialQueue();
  async relocateDimancheNotesOnce(): Promise<void> {}
  private entries = new Map<string, DailyEntry>();
  private weeklyReviews = new Map<string, WeeklyReview>();
  private weeklyObjectives = new Map<string, WeeklyObjective>();
  private weeklyObjectiveResults = new Map<string, WeeklyObjectiveResult>();
  private midWeekDecisions = new Map<string, MidWeekDecisions>();
  private weeklyCommitments = new Map<string, WeeklyCommitment>();
  private aiTrials = new Map<string, AiTrial>();
  private rescueTimeSnapshotCache = new Map<string, RescueTimeSnapshotCacheEntry>();
  private monthlyReviews = new Map<string, MonthlyReview>();
  private annualGoals = new Map<string, AnnualGoal>();
  private settings: AppSettings = defaultAppSettings();
  private tasks = new Map<string, Task>();
  private projects = new Map<string, Project>();
  private contexts = new Map<string, TaskContext>();
  private events = new Map<string, TaskEvent>();
  private pomodoroSessions = new Map<string, PomodoroSession>();
  private pomodoroSegments = new Map<string, PomodoroSegment>();
  private recurringTemplates = new Map<string, RecurringTaskTemplate>();
  private aiMessages = new Map<string, AiMessage>();
  private aiProposals = new Map<string, AiProposal>();
  private aiMemories = new Map<string, AiMemory>();
  private readonly calendarSync = new CalendarSyncMemoryStore();
  private readonly health = new HealthMemoryStore();
  private readonly timeAllocation = new TimeAllocationMemoryStore();
  private readonly finance = new FinanceMemoryStore();

  async initialize(): Promise<void> {
    return Promise.resolve();
  }

  // --- Finance (Phase 2) ---------------------------------------------------------------

  async listFinancePeople() {
    return Promise.resolve(this.finance.listPeople());
  }

  async saveFinancePerson(person: import("../../domain/finance").FinancePerson) {
    return Promise.resolve(this.finance.savePerson(person));
  }

  async listFinanceAccounts(filters?: import("../../domain/finance").FinanceAccountFilters) {
    return Promise.resolve(this.finance.listAccounts(filters));
  }

  async saveFinanceAccount(account: import("../../domain/finance").FinanceAccount) {
    return Promise.resolve(this.finance.saveAccount(account));
  }

  async closeFinanceAccount(id: string) {
    return Promise.resolve(this.finance.closeAccount(id));
  }

  async listFinanceCategories(includeArchived?: boolean) {
    return Promise.resolve(this.finance.listCategories(includeArchived));
  }

  async saveFinanceCategory(category: import("../../domain/finance").FinanceCategory) {
    return Promise.resolve(this.finance.saveCategory(category));
  }

  async archiveFinanceCategory(id: string, reassignToId: string) {
    return Promise.resolve(this.finance.archiveCategory(id, reassignToId));
  }

  async seedFinanceDefaultCategories() {
    return Promise.resolve(this.finance.seedDefaultCategories());
  }

  async listFinanceRules() {
    return Promise.resolve(this.finance.listRules());
  }

  async saveFinanceRule(rule: import("../../domain/finance").FinanceRule) {
    return Promise.resolve(this.finance.saveRule(rule));
  }

  async deleteFinanceRule(id: string) {
    this.finance.deleteRule(id);
    return Promise.resolve();
  }

  async listFinanceMerchantMemory(
    filters?: import("../../domain/finance").FinanceMerchantMemoryFilters,
  ) {
    return Promise.resolve(this.finance.listMerchantMemory(filters));
  }

  async upsertFinanceMerchantMemory(
    entry: import("../../domain/finance").FinanceMerchantMemoryEntry,
  ) {
    return Promise.resolve(this.finance.upsertMerchantMemory(entry));
  }

  async forgetFinanceMerchantMemory(merchantKey: string, accountId: string, sign: -1 | 0 | 1) {
    this.finance.forgetMerchantMemory(merchantKey, accountId, sign);
    return Promise.resolve();
  }

  async listFinanceTransactions(
    filters?: import("../../domain/finance").FinanceTransactionFilters,
  ) {
    return Promise.resolve(this.finance.listTransactions(filters));
  }

  async countFinanceTransactions(
    filters?: import("../../domain/finance").FinanceTransactionFilters,
  ) {
    return Promise.resolve(this.finance.countTransactions(filters));
  }

  async getFinanceTransaction(id: string) {
    return Promise.resolve(this.finance.getTransaction(id));
  }

  async saveFinanceTransaction(txn: import("../../domain/finance").FinanceTransaction) {
    return Promise.resolve(this.finance.saveTransaction(txn));
  }

  async setFinanceTransactionCategory(
    input: import("../../domain/finance").SetFinanceTransactionCategoryInput,
  ) {
    return Promise.resolve(this.finance.setTransactionCategory(input));
  }

  async bulkUpdateFinanceTransactions(
    ids: string[],
    patch: import("../../domain/finance").BulkUpdateFinanceTransactionsPatch,
  ) {
    return Promise.resolve(this.finance.bulkUpdateTransactions(ids, patch));
  }

  async saveFinanceTransactionSplits(
    transactionId: string,
    splits: import("../../domain/finance").FinanceTransactionSplit[],
  ) {
    return Promise.resolve(this.finance.saveTransactionSplits(transactionId, splits));
  }

  async listFinanceTransactionSplits(transactionId: string) {
    return Promise.resolve(this.finance.listTransactionSplits(transactionId));
  }

  async setFinanceTransfer(
    pair: import("../../domain/finance").SetFinanceTransferPair | null,
    groupId?: string,
  ) {
    this.finance.setTransfer(pair, groupId);
    return Promise.resolve();
  }

  async clearFinanceTransfer(transactionId: string) {
    this.finance.clearTransfer(transactionId);
    return Promise.resolve();
  }

  async listFinanceImportProfiles() {
    return Promise.resolve(this.finance.listImportProfiles());
  }

  async saveFinanceImportProfile(profile: import("../../domain/finance").FinanceImportProfile) {
    return Promise.resolve(this.finance.saveImportProfile(profile));
  }

  async findFinanceImportProfileBySignature(signature: string) {
    return Promise.resolve(this.finance.findImportProfileBySignature(signature));
  }

  async importFinanceTransactions(input: import("../../domain/finance").FinanceImportRequest) {
    return Promise.resolve(this.finance.importTransactions(input));
  }

  async listFinanceImportBatches(limit?: number) {
    return Promise.resolve(this.finance.listImportBatches(limit));
  }

  async undoFinanceImportBatch(batchId: string) {
    return Promise.resolve(this.finance.undoImportBatch(batchId));
  }

  async deleteFinanceTransactionsBeforeOpeningDate(accountId: string) {
    return Promise.resolve(this.finance.deleteTransactionsBeforeOpeningDate(accountId));
  }

  async listFinanceCategorySuggestions(
    status?: import("../../domain/finance").FinanceCategorySuggestion["status"],
    limit?: number,
  ) {
    return Promise.resolve(this.finance.listCategorySuggestions(status, limit));
  }

  async saveFinanceCategorySuggestions(
    suggestions: import("../../domain/finance").FinanceCategorySuggestion[],
  ) {
    return Promise.resolve(this.finance.saveCategorySuggestions(suggestions));
  }

  async decideFinanceCategorySuggestion(
    id: string,
    decision: import("../../domain/finance").DecideFinanceCategorySuggestionInput,
  ) {
    return Promise.resolve(this.finance.decideCategorySuggestion(id, decision));
  }

  async getDailyEntry(date: string): Promise<DailyEntry | null> {
    const existing = this.entries.get(date);
    return existing ? ((await this.decorateEntries([existing]))[0] ?? null) : null;
  }

  async saveDailyEntry(entry: DailyEntry): Promise<void> {
    this.saveDailyEntryInternal(entry);
  }

  async patchDailyEntry(date: string, patch: DailyEntryPatch): Promise<DailyEntry> {
    return cloneEntry(this.patchDailyEntryInternal(date, patch));
  }

  private patchDailyEntryInternal(date: string, patch: DailyEntryPatch): DailyEntry {
    const next = applyDailyEntryPatch(this.entries.get(date) ?? createEmptyDailyEntry(date), patch);
    this.saveDailyEntryInternal(next);
    return next;
  }

  private saveDailyEntryInternal(entry: DailyEntry): void {
    const { impliedAnswers, ...stored } = normalizePrinciples(cloneEntry(entry));
    this.entries.set(entry.date, stored);
  }

  async listDailyEntries(limit = 30): Promise<DailyEntry[]> {
    const sorted = [...this.entries.values()]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, limit);

    return this.decorateEntries(sorted);
  }

  async listDailyEntriesOnOrBefore(endDate: string, limit = 180): Promise<DailyEntry[]> {
    const sorted = [...this.entries.values()]
      .filter((entry) => entry.date <= endDate)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, limit);

    return this.decorateEntries(sorted);
  }

  async listDailyEntryViews(dates: string[]) {
    return this.decorateEntries(
      dates.map((date) => this.entries.get(date) ?? createEmptyDailyEntry(date)),
    );
  }

  async listDailyEntriesInRange(startDate: string, endDate: string): Promise<DailyEntry[]> {
    const sorted = [...this.entries.values()]
      .filter((entry) => entry.date >= startDate && entry.date <= endDate)
      .sort((a, b) => b.date.localeCompare(a.date));

    return this.decorateEntries(sorted);
  }

  async getWeeklyReview(weekStartDate: string): Promise<WeeklyReview | null> {
    const normalized = buildWeekDates(weekStartDate);
    const existing = this.weeklyReviews.get(normalized);
    return existing ? cloneWeeklyReview(existing) : null;
  }

  async saveWeeklyReview(review: WeeklyReview): Promise<void> {
    return this.saveWeeklyReviewInternal(review);
  }

  async patchWeeklyReview(weekStartDate: string, patch: WeeklyReviewPatch): Promise<WeeklyReview> {
    return cloneWeeklyReview(this.patchWeeklyReviewInternal(weekStartDate, patch));
  }

  private patchWeeklyReviewInternal(weekStartDate: string, patch: WeeklyReviewPatch): WeeklyReview {
    const normalized = buildWeekDates(weekStartDate);
    const next = applyWeeklyReviewPatch(
      this.weeklyReviews.get(normalized) ?? createEmptyWeeklyReview(normalized),
      patch,
    );
    this.saveWeeklyReviewInternal(next);
    return next;
  }

  private saveWeeklyReviewInternal(review: WeeklyReview): void {
    const normalized = buildWeekDates(review.weekStartDate);
    const nextReview = {
      ...cloneWeeklyReview(review),
      weekStartDate: normalized,
      weekEndDate: addDays(normalized, 6),
    };
    this.weeklyReviews.set(normalized, nextReview);
  }

  async listWeeklyReviews(limit = 12): Promise<WeeklyReview[]> {
    return [...this.weeklyReviews.values()]
      .sort((left, right) => right.weekStartDate.localeCompare(left.weekStartDate))
      .slice(0, limit)
      .map((review) => cloneWeeklyReview(review));
  }

  async listWeeklyReviewsOverlapping(startDate: string, endDate: string): Promise<WeeklyReview[]> {
    return [...this.weeklyReviews.values()]
      .filter((review) =>
        journalPeriodOverlaps(review.weekStartDate, review.weekEndDate, startDate, endDate),
      )
      .sort((left, right) => right.weekStartDate.localeCompare(left.weekStartDate))
      .map((review) => cloneWeeklyReview(review));
  }

  async computeWeeklyReviewSummary(weekStartDate: string) {
    const normalized = buildWeekDates(weekStartDate);
    const entries = await this.decorateEntries(
      listWeekDates(normalized).map(
        (date) => this.entries.get(date) ?? createEmptyDailyEntry(date),
      ),
    );

    return buildWeeklyReviewSummary(normalized, entries);
  }

  async listWeeklyObjectives(): Promise<WeeklyObjective[]> {
    return [...this.weeklyObjectives.values()]
      .sort(
        (left, right) => left.sortOrder - right.sortOrder || left.title.localeCompare(right.title),
      )
      .map((objective) => cloneWeeklyObjective(objective));
  }

  async saveWeeklyObjective(objective: WeeklyObjective): Promise<WeeklyObjective> {
    return this.saveWeeklyObjectiveInternal(objective);
  }

  private saveWeeklyObjectiveInternal(objective: WeeklyObjective): WeeklyObjective {
    const timestamp = nowIso();
    const nextObjective = createEmptyWeeklyObjective({
      ...cloneWeeklyObjective(objective),
      id: objective.id || createEntityId("weekly-objective"),
      title: objective.title.trim(),
      createdAt: objective.createdAt || timestamp,
      updatedAt: timestamp,
    });
    this.weeklyObjectives.set(nextObjective.id, nextObjective);
    return cloneWeeklyObjective(nextObjective);
  }

  async deleteWeeklyObjective(objectiveId: string): Promise<void> {
    this.weeklyObjectives.delete(objectiveId);
    for (const [key, result] of this.weeklyObjectiveResults) {
      if (result.objectiveId === objectiveId) {
        this.weeklyObjectiveResults.delete(key);
      }
    }
  }

  async getWeeklyObjectiveResults(weekStartDate: string): Promise<WeeklyObjectiveResult[]> {
    const normalized = buildWeekDates(weekStartDate);
    return [...this.weeklyObjectiveResults.values()]
      .filter((result) => result.weekStartDate === normalized)
      .map((result) => ({ ...result }));
  }

  async getMidWeekDecisions(weekStartDate: string): Promise<MidWeekDecisions | null> {
    const row = this.midWeekDecisions.get(buildWeekDates(weekStartDate));
    return row
      ? {
          ...row,
          laggingSnapshot: row.laggingSnapshot ? structuredClone(row.laggingSnapshot) : null,
        }
      : null;
  }

  async saveMidWeekDecisions(input: MidWeekDecisionsSaveInput): Promise<void> {
    const weekStartDate = buildWeekDates(input.weekStartDate);
    const stored = this.midWeekDecisions.get(weekStartDate);
    this.midWeekDecisions.set(weekStartDate, {
      weekStartDate,
      decisions: input.decisions,
      decidedOnDate: input.decidedOnDate,
      laggingSnapshot: input.laggingSnapshot
        ? structuredClone(input.laggingSnapshot)
        : (stored?.laggingSnapshot ?? null),
      updatedAt: input.updatedAt,
    });
  }

  async listWeeklyCommitments(weekStartDate: string): Promise<WeeklyCommitment[]> {
    const week = buildWeekDates(weekStartDate);
    return [...this.weeklyCommitments.values()]
      .filter((row) => row.weekStartDate === week)
      .sort((left, right) => (left.lineId < right.lineId ? -1 : 1))
      .map((row) => ({ ...row }));
  }

  async patchWeeklyCommitment(
    weekStartDate: string,
    lineId: string,
    patch: WeeklyCommitmentPatch,
  ): Promise<WeeklyCommitment> {
    const week = buildWeekDates(weekStartDate);
    const key = `${week}:${lineId}`;
    const row = {
      ...(this.weeklyCommitments.get(key) ?? createWeeklyCommitment(week, lineId)),
      ...definedFields(patch),
      updatedAt: nowIso(),
    };
    this.weeklyCommitments.set(key, row);
    return { ...row };
  }

  async createWeeklyCommitmentIfAbsent(row: WeeklyCommitment): Promise<boolean> {
    const weekStartDate = buildWeekDates(row.weekStartDate);
    const key = `${weekStartDate}:${row.lineId}`;
    if (this.weeklyCommitments.has(key)) return false;
    this.weeklyCommitments.set(key, { ...row, weekStartDate, updatedAt: nowIso() });
    return true;
  }

  async listAiTrials(fromWeek: string, toWeek: string): Promise<AiTrial[]> {
    const [from, to] = [buildWeekDates(fromWeek), buildWeekDates(toWeek)];
    return [...this.aiTrials.values()]
      .filter((trial) => trial.weekStartDate >= from && trial.weekStartDate <= to)
      .sort((left, right) =>
        `${left.createdAt}${left.id}` < `${right.createdAt}${right.id}` ? -1 : 1,
      )
      .map((trial) => ({ ...trial }));
  }

  async saveAiTrial(trial: AiTrial): Promise<void> {
    const stored = this.aiTrials.get(trial.id);
    this.aiTrials.set(trial.id, {
      ...trial,
      weekStartDate: stored?.weekStartDate ?? buildWeekDates(trial.weekStartDate),
      createdAt: stored?.createdAt ?? trial.createdAt,
      updatedAt: nowIso(),
    });
  }

  async deleteAiTrial(id: string): Promise<void> {
    this.aiTrials.delete(id);
  }

  private rescueTimeCacheKey(
    weekStartDate: string,
    kind: RescueTimeSnapshotCacheKind,
    credentialFingerprint: string,
  ): string {
    return `${buildWeekDates(weekStartDate)}:${kind}:${credentialFingerprint}`;
  }

  async getRescueTimeSnapshotCache(
    weekStartDate: string,
    kind: RescueTimeSnapshotCacheKind,
    credentialFingerprint: string,
  ): Promise<RescueTimeSnapshotCacheEntry | null> {
    const entry = this.rescueTimeSnapshotCache.get(
      this.rescueTimeCacheKey(weekStartDate, kind, credentialFingerprint),
    );
    return entry ? { ...entry } : null;
  }

  async saveRescueTimeSnapshotCache(entry: RescueTimeSnapshotCacheEntry): Promise<void> {
    const weekStartDate = buildWeekDates(entry.weekStartDate);
    this.rescueTimeSnapshotCache.set(
      this.rescueTimeCacheKey(weekStartDate, entry.kind, entry.credentialFingerprint),
      { ...entry, weekStartDate },
    );
  }

  async pruneRescueTimeSnapshotCache(keepFingerprint: string | null): Promise<void> {
    for (const [key, entry] of this.rescueTimeSnapshotCache) {
      if (entry.credentialFingerprint !== keepFingerprint) {
        this.rescueTimeSnapshotCache.delete(key);
      }
    }
  }

  /** Read, merge and write run synchronously (no `await`), so calls cannot interleave. */
  async mergeRescueTimeObjectiveSecondsCache(input: {
    weekStartDate: string;
    credentialFingerprint: string;
    values: Record<string, { seconds: number; fetchedAt: string; mapping?: string }>;
    fetchedAt: string;
  }): Promise<void> {
    const weekStartDate = buildWeekDates(input.weekStartDate);
    const key = this.rescueTimeCacheKey(
      weekStartDate,
      "objective_seconds",
      input.credentialFingerprint,
    );
    const merged = mergeObjectiveSecondsPayload(
      this.rescueTimeSnapshotCache.get(key)?.payloadJson ?? null,
      input.values,
    );
    this.rescueTimeSnapshotCache.set(key, {
      weekStartDate,
      kind: "objective_seconds",
      credentialFingerprint: input.credentialFingerprint,
      payloadJson: JSON.stringify(merged),
      fetchedAt: input.fetchedAt,
    });
  }

  async saveWeeklyObjectiveResult(result: WeeklyObjectiveResult): Promise<void> {
    const normalized = buildWeekDates(result.weekStartDate);
    const timestamp = nowIso();
    const nextResult: WeeklyObjectiveResult = {
      weekStartDate: normalized,
      objectiveId: result.objectiveId,
      achieved: result.achieved,
      updatedAt: timestamp,
    };
    this.weeklyObjectiveResults.set(`${normalized}:${result.objectiveId}`, nextResult);

    const objective = this.weeklyObjectives.get(result.objectiveId);
    if (!objective) {
      return;
    }

    const nextObjective = objectiveAfterManualAchievement(objective, normalized, result.achieved);
    if (nextObjective !== objective) {
      this.weeklyObjectives.set(objective.id, {
        ...nextObjective,
        updatedAt: timestamp,
      });
    }
  }

  async getMonthlyReview(monthKey: string): Promise<MonthlyReview | null> {
    const normalized = getMonthKey(`${monthKey}-01`);
    const existing = this.monthlyReviews.get(normalized);
    return existing ? cloneMonthlyReview(existing) : null;
  }

  async saveMonthlyReview(review: MonthlyReview): Promise<void> {
    return this.saveMonthlyReviewInternal(review);
  }

  async patchMonthlyReview(monthKey: string, patch: MonthlyReviewPatch): Promise<MonthlyReview> {
    return cloneMonthlyReview(this.patchMonthlyReviewInternal(monthKey, patch));
  }

  private patchMonthlyReviewInternal(monthKey: string, patch: MonthlyReviewPatch): MonthlyReview {
    const normalized = getMonthKey(`${monthKey}-01`);
    const next = applyMonthlyReviewPatch(
      this.monthlyReviews.get(normalized) ?? createEmptyMonthlyReview(normalized),
      patch,
    );
    this.saveMonthlyReviewInternal(next);
    return next;
  }

  private saveMonthlyReviewInternal(review: MonthlyReview): void {
    const normalized = getMonthKey(`${review.monthKey}-01`);
    this.monthlyReviews.set(normalized, {
      ...cloneMonthlyReview(review),
      monthKey: normalized,
    });
  }

  async listMonthlyReviews(limit = 12): Promise<MonthlyReview[]> {
    return [...this.monthlyReviews.values()]
      .sort((left, right) => right.monthKey.localeCompare(left.monthKey))
      .slice(0, limit)
      .map((review) => cloneMonthlyReview(review));
  }

  async listMonthlyReviewsOverlapping(
    startDate: string,
    endDate: string,
  ): Promise<MonthlyReview[]> {
    return [...this.monthlyReviews.values()]
      .filter((review) =>
        journalPeriodOverlaps(review.monthStartDate, review.monthEndDate, startDate, endDate),
      )
      .sort((left, right) => right.monthKey.localeCompare(left.monthKey))
      .map((review) => cloneMonthlyReview(review));
  }

  async computeMonthlyReviewSummary(monthKey: string) {
    const normalized = getMonthKey(`${monthKey}-01`);
    const entries = (
      await this.decorateEntries(
        [...this.entries.values()].filter((entry) => getMonthKey(entry.date) === normalized),
      )
    ).sort((left, right) => left.date.localeCompare(right.date));
    const weekStarts = listWeekStartsForMonth(normalized);
    const weeklySummaries = await Promise.all(
      weekStarts.map((weekStartDate) => this.computeWeeklyReviewSummary(weekStartDate)),
    );
    const weeklyReviews = weekStarts
      .map((weekStartDate) => this.weeklyReviews.get(weekStartDate))
      .filter((review): review is WeeklyReview => Boolean(review))
      .map((review) => cloneWeeklyReview(review));

    return buildMonthlyReviewSummary(normalized, entries, weeklyReviews, weeklySummaries);
  }

  async listAnnualGoals(): Promise<AnnualGoal[]> {
    return [...this.annualGoals.values()]
      .sort((left, right) => left.title.localeCompare(right.title))
      .map((goal) => cloneAnnualGoal(goal));
  }

  async saveAnnualGoal(goal: AnnualGoal): Promise<AnnualGoal> {
    return this.saveAnnualGoalInternal(goal);
  }

  async createAnnualGoalIfAbsent(goal: AnnualGoal): Promise<boolean> {
    if (this.annualGoals.has(goal.id)) return false;
    this.saveAnnualGoalInternal(goal);
    return true;
  }

  private saveAnnualGoalInternal(goal: AnnualGoal): AnnualGoal {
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

    this.annualGoals.set(nextGoal.id, cloneAnnualGoal(nextGoal));
    return cloneAnnualGoal(nextGoal);
  }

  async deleteAnnualGoal(goalId: string): Promise<void> {
    this.annualGoals.delete(goalId);
  }

  async computeAnnualGoalSnapshots(year: number, asOfDate: string = getTodayDate()) {
    const entries = await this.decorateEntries(
      [...this.entries.values()].filter((entry) => entry.date.startsWith(`${year}-`)),
    );
    const weekStarts = [...new Set(entries.map((entry) => buildWeekDates(entry.date)))].sort();
    const weeklySummaries = await Promise.all(
      weekStarts.map((weekStartDate) => this.computeWeeklyReviewSummary(weekStartDate)),
    );
    const goals = [...this.annualGoals.values()].map((goal) => cloneAnnualGoal(goal));
    const weightTrend = goals.some((goal) => goal.sourceId === "health_weight_trend")
      ? await loadWeightTrend(this, asOfDate)
      : [];
    return buildAnnualGoalSnapshots(goals, year, entries, weeklySummaries, asOfDate, weightTrend);
  }

  async getSettings(): Promise<AppSettings> {
    return structuredClone(normalizeAppSettings(this.settings));
  }

  async saveSettings(settings: AppSettings): Promise<void> {
    this.settings = structuredClone(normalizeAppSettings(settings));
  }

  async updateSettings(updater: SettingsUpdater): Promise<AppSettings> {
    // No await: read/apply/write form one synchronous operation. Clone before exposing
    // the snapshot so an updater that mutates and throws cannot damage stored settings.
    const current = structuredClone(normalizeAppSettings(this.settings));
    const next = normalizeAppSettings(updater(current));
    this.settings = structuredClone(next);
    return structuredClone(next);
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
    const matches = [...this.aiMessages.values()]
      .filter(
        (message) =>
          message.surface === surface &&
          message.scopeKey === scopeKey &&
          message.inputHash === inputHash &&
          message.status === "ok",
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));

    return matches[0] ? { ...matches[0] } : null;
  }

  async getAiMessageRecord(
    surface: AiSurface,
    scopeKey: string,
    inputHash: string,
  ): Promise<AiMessage | null> {
    const matches = [...this.aiMessages.values()]
      .filter(
        (message) =>
          message.surface === surface &&
          message.scopeKey === scopeKey &&
          message.inputHash === inputHash,
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));

    return matches[0] ? { ...matches[0] } : null;
  }

  async getLatestAiMessage(
    surface: AiSurface,
    scopeKey: string,
    status?: AiMessage["status"],
  ): Promise<AiMessage | null> {
    const matches = [...this.aiMessages.values()]
      .filter(
        (message) =>
          message.surface === surface &&
          message.scopeKey === scopeKey &&
          (status === undefined || message.status === status),
      )
      .sort((left, right) => {
        const byCreatedAt = right.createdAt.localeCompare(left.createdAt);
        return byCreatedAt !== 0 ? byCreatedAt : right.id.localeCompare(left.id);
      });

    return matches[0] ? { ...matches[0] } : null;
  }

  async saveAiMessage(message: AiMessage): Promise<AiMessage> {
    const persisted = { ...message };
    this.aiMessages.set(message.id, persisted);
    return { ...persisted };
  }

  async saveCoachPulseEpisode(
    message: AiMessage,
    proposals: AiProposal[],
  ): Promise<{ message: AiMessage; proposals: AiProposal[] }> {
    const savedMessage = await this.saveAiMessage(message);
    for (const [id, proposal] of this.aiProposals.entries()) {
      if (proposal.messageId === savedMessage.id && proposal.status === "pending") {
        this.aiProposals.delete(id);
      }
    }

    const savedProposals: AiProposal[] = [];
    for (const proposal of proposals) {
      const persisted = { ...proposal, messageId: savedMessage.id };
      this.aiProposals.set(persisted.id, persisted);
      savedProposals.push({ ...persisted });
    }

    return { message: savedMessage, proposals: savedProposals };
  }

  async listAiMessages(surface?: AiSurface, limit = 50): Promise<AiMessage[]> {
    const messages = [...this.aiMessages.values()]
      .filter((message) => !surface || message.surface === surface)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, limit);
    return messages.map((message) => ({ ...message }));
  }

  async listAiMessagesForDate(date: string): Promise<AiMessage[]> {
    return [...this.aiMessages.values()]
      .filter((message) => message.scopeKey === date || message.scopeKey.startsWith(`${date}#`))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((message) => ({ ...message }));
  }

  async listAiMessagesSince(sinceIso: string, limit = 10_000): Promise<AiMessage[]> {
    return [...this.aiMessages.values()]
      .filter((message) => message.createdAt >= sinceIso)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, limit)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((message) => ({ ...message }));
  }

  async listAiProposals(messageId: string): Promise<AiProposal[]> {
    return [...this.aiProposals.values()]
      .filter((proposal) => proposal.messageId === messageId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((proposal) => ({ ...proposal }));
  }

  async listAiProposalsSince(sinceIso: string): Promise<AiProposal[]> {
    return [...this.aiProposals.values()]
      .filter((proposal) => proposal.createdAt >= sinceIso)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((proposal) => ({ ...proposal }));
  }

  async computeAiUsageForMonth(monthKey: string): Promise<AiUsageTotals> {
    const { startIso, endIso } = monthKeyToLocalRange(monthKey);
    const rows = new Map<AiProviderId, AiProviderUsage>();
    for (const message of this.aiMessages.values()) {
      // What the app wrote itself called no model, so it is not a call.
      const provider = message.status === "local" ? null : aiProviderOfModel(message.model);
      if (!provider || message.createdAt < startIso || message.createdAt >= endIso) continue;
      const row = rows.get(provider) ?? {
        provider,
        callCount: 0,
        tokensPrompt: 0,
        tokensCompletion: 0,
      };
      rows.set(provider, {
        provider,
        callCount: row.callCount + 1,
        tokensPrompt: row.tokensPrompt + (message.tokensPrompt ?? 0),
        tokensCompletion: row.tokensCompletion + (message.tokensCompletion ?? 0),
      });
    }
    return buildAiUsageTotals(monthKey, [...rows.values()]);
  }

  async saveAiProposal(proposal: AiProposal): Promise<AiProposal> {
    this.aiProposals.set(proposal.id, { ...proposal });
    return { ...proposal };
  }

  async clearPendingAiProposals(messageId: string): Promise<void> {
    for (const [id, proposal] of this.aiProposals.entries()) {
      if (proposal.messageId === messageId && proposal.status === "pending") {
        this.aiProposals.delete(id);
      }
    }
  }

  async expireStaleAiProposals(today: string): Promise<number> {
    const rows = [...this.aiProposals.values()].map((proposal) => ({
      proposal,
      message: this.aiMessages.get(proposal.messageId) ?? null,
    }));
    const ids = selectExpiredProposalIds(rows, today, {
      activeTaskIds: new Set(
        referencedTaskIds(rows).filter((id) => this.tasks.get(id)?.status === "active"),
      ),
      closedWeeks: new Set(
        [...this.weeklyReviews.values()]
          .filter((review) => review.status === "closed")
          .map((review) => review.weekStartDate),
      ),
      closedMonths: new Set(
        [...this.monthlyReviews.values()]
          .filter((review) => review.status === "closed")
          .map((review) => review.monthKey),
      ),
    });
    const decidedAt = nowIso();
    for (const id of ids) {
      const proposal = this.aiProposals.get(id);
      if (proposal) this.aiProposals.set(id, { ...proposal, status: "expired", decidedAt });
    }
    return ids.length;
  }

  async decideAiProposal(
    id: string,
    status: "accepted" | "dismissed",
    appliedEntityId?: string,
  ): Promise<AiProposal> {
    const existing = this.aiProposals.get(id);
    if (!existing) {
      throw new Error(`AI proposal not found: ${id}`);
    }

    const updated: AiProposal = {
      ...existing,
      status,
      appliedEntityId: appliedEntityId ?? null,
      decidedAt: nowIso(),
    };
    this.aiProposals.set(id, updated);
    return { ...updated };
  }

  async acceptAiProposal(
    proposalId: string,
    effect: AcceptEffect | null,
  ): Promise<AiProposalAcceptResult> {
    const proposal = this.aiProposals.get(proposalId);
    if (!proposal) throw new Error(`AI proposal not found: ${proposalId}`);
    if (proposal.status === "accepted") {
      if (
        effect?.kind === "memory" &&
        !this.aiMemories.has(proposal.appliedEntityId ?? effect.memory.id)
      ) {
        throw new Error(`AI memory not found: ${proposal.appliedEntityId ?? effect.memory.id}`);
      }
      if (
        effect?.kind === "weeklyObjective" &&
        !this.weeklyObjectives.has(proposal.appliedEntityId ?? effect.objective.id)
      ) {
        throw new Error(
          `Weekly objective not found: ${proposal.appliedEntityId ?? effect.objective.id}`,
        );
      }
      const appliedEntityId =
        proposal.appliedEntityId ??
        (effect?.kind === "memory"
          ? effect.memory.id
          : effect?.kind === "weeklyObjective"
            ? effect.objective.id
            : null);
      return { proposal: { ...proposal }, appliedEntityId, effectApplied: false };
    }
    if (!effect || proposal.status !== "pending")
      return { proposal: { ...proposal }, appliedEntityId: null, effectApplied: false };

    // All internal effect writers below are synchronous. No other caller can interleave
    // between their mutations and the decision; rollback restores all affected maps.
    const snapshot = {
      aiProposals: new Map(this.aiProposals),
      ...(effect.kind === "memory" ? { aiMemories: new Map(this.aiMemories) } : {}),
      ...(effect.kind === "weeklyObjective"
        ? { weeklyObjectives: new Map(this.weeklyObjectives) }
        : {}),
      ...(effect.kind === "weeklyReview" ? { weeklyReviews: new Map(this.weeklyReviews) } : {}),
      ...(effect.kind === "monthlyReview" ? { monthlyReviews: new Map(this.monthlyReviews) } : {}),
      ...(effect.kind === "dailyEntry" ? { entries: new Map(this.entries) } : {}),
      ...(effect.kind === "goalEvaluation" ? { annualGoals: new Map(this.annualGoals) } : {}),
      ...(effect.kind === "gtdTask"
        ? {
            tasks: new Map(this.tasks),
            contexts: new Map(this.contexts),
            events: new Map(this.events),
            recurringTemplates: new Map(this.recurringTemplates),
          }
        : {}),
    };
    try {
      let appliedEntityId: string;
      switch (effect.kind) {
        case "memory":
          appliedEntityId = (
            this.aiMemories.get(effect.memory.id) ?? this.saveAiMemoryInternal(effect.memory)
          ).id;
          break;
        case "weeklyObjective":
          appliedEntityId = this.saveWeeklyObjectiveInternal(effect.objective).id;
          break;
        case "weeklyReview":
          appliedEntityId = this.patchWeeklyReviewInternal(
            effect.weekStartDate,
            effect.patch,
          ).weekStartDate;
          break;
        case "monthlyReview":
          appliedEntityId = this.patchMonthlyReviewInternal(effect.monthKey, effect.patch).monthKey;
          break;
        case "dailyEntry":
          this.patchDailyEntryInternal(effect.date, effect.patch);
          appliedEntityId = effect.date;
          break;
        case "goalEvaluation": {
          const goal = this.annualGoals.get(effect.goalId);
          if (!goal)
            return { proposal: { ...proposal }, appliedEntityId: null, effectApplied: false };
          appliedEntityId = this.saveAnnualGoalInternal(
            updateAnnualGoalEvaluation(goal, effect.monthKey, effect.evaluation),
          ).id;
          break;
        }
        case "gtdTask": {
          const task = this.tasks.get(effect.taskId);
          const next = task ? taskForAcceptEffect(task, effect) : null;
          if (!task || !next)
            return { proposal: { ...proposal }, appliedEntityId: null, effectApplied: false };
          this.saveTaskInternal(next);
          if (effect.action === "drop" && task.recurringTemplateId) {
            const template = this.getExistingRecurringTemplate(task.recurringTemplateId);
            this.recurringTemplates.set(template.id, {
              ...cloneRecurringTemplate(template),
              pendingMissedOccurrences: 0,
              updatedAt: nowIso(),
            });
          }
          appliedEntityId = task.id;
          break;
        }
      }
      const accepted: AiProposal = {
        ...proposal,
        status: "accepted",
        appliedEntityId,
        decidedAt: nowIso(),
      };
      this.aiProposals.set(proposalId, accepted);
      return { proposal: { ...accepted }, appliedEntityId, effectApplied: true };
    } catch (error) {
      Object.assign(this, snapshot);
      throw error;
    }
  }

  async listAiMemories(filters: AiMemoryFilters = {}): Promise<AiMemory[]> {
    let memories = [...this.aiMemories.values()];

    if (filters.status) {
      const statuses = Array.isArray(filters.status) ? filters.status : [filters.status];
      memories = memories.filter((memory) => statuses.includes(memory.status));
    }

    if (filters.kind) {
      const kinds = Array.isArray(filters.kind) ? filters.kind : [filters.kind];
      memories = memories.filter((memory) => kinds.includes(memory.kind));
    }

    if (typeof filters.pinned === "boolean") {
      memories = memories.filter((memory) => memory.pinned === filters.pinned);
    }

    if (filters.activeOnDate) {
      memories = memories.filter(
        (memory) => !memory.expiresAt || memory.expiresAt >= filters.activeOnDate!,
      );
    }

    return memories
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((memory) => ({ ...memory }));
  }

  async saveAiMemory(memory: AiMemory): Promise<AiMemory> {
    return this.saveAiMemoryInternal(memory);
  }

  private saveAiMemoryInternal(memory: AiMemory): AiMemory {
    const persisted = { ...memory };
    this.aiMemories.set(persisted.id, persisted);
    return { ...persisted };
  }

  async archiveAiMemory(
    id: string,
    reason: "expired" | "contradicted" | "resolved",
  ): Promise<void> {
    const existing = this.aiMemories.get(id);
    if (!existing) {
      throw new Error(`AI memory not found: ${id}`);
    }

    const detailSuffix = `[archive:${reason}]`;
    const detail = existing.detail.includes(detailSuffix)
      ? existing.detail
      : `${existing.detail}${existing.detail ? " " : ""}${detailSuffix}`.trim();

    this.aiMemories.set(id, {
      ...existing,
      status: reason === "contradicted" ? "contradicted" : "archived",
      detail,
      lastConfirmedAt: nowIso(),
    });
  }

  async getStorageInfo(): Promise<StorageInfo | null> {
    return null;
  }

  async createBackup(_kind?: "manual" | "auto", _options?: BackupOptions): Promise<never> {
    throw new Error("Les backups SQLite ne sont disponibles qu'en mode desktop.");
  }

  async importGoogleTasksExport(rawJson: unknown): Promise<GtdImportSummary> {
    const payload = buildGoogleTasksImport(rawJson);

    for (const context of payload.contexts) {
      this.contexts.set(context.id, { ...context });
    }

    for (const project of payload.projects) {
      this.projects.set(project.id, cloneProject(project));
    }

    for (const task of payload.tasks) {
      this.tasks.set(task.id, cloneTask(task));
    }

    return payload.summary;
  }

  async getGtdOverview(): Promise<{
    taskCount: number;
    projectCount: number;
    contextCount: number;
  }> {
    return {
      taskCount: this.tasks.size,
      projectCount: this.projects.size,
      contextCount: this.contexts.size,
    };
  }

  async moveTasksWithContextToBucket(contextId: string, bucket: Task["bucket"]): Promise<number> {
    const updates = selectTasksForBucketNormalization(
      this.tasks.values(),
      hasContext(contextId),
      bucket,
      nowIso(),
    );

    for (const updated of updates) {
      this.tasks.set(updated.id, updated);
    }

    return updates.length;
  }

  async moveTasksWithScheduledDatesToBucket(bucket: Task["bucket"]): Promise<number> {
    const updates = selectTasksForBucketNormalization(
      this.tasks.values(),
      hasScheduledDate,
      bucket,
      nowIso(),
    );

    for (const updated of updates) {
      this.tasks.set(updated.id, updated);
    }

    return updates.length;
  }

  async collapseGoogleRecurringTasks(rawJson: unknown): Promise<number> {
    const payload = buildGoogleTasksImport(rawJson);

    for (const context of payload.contexts) {
      this.contexts.set(context.id, { ...context });
    }

    const { upserts, deleteIds } = planGoogleRecurringCollapse(
      payload,
      [...this.tasks.values()],
      nowIso(),
    );

    for (const task of upserts) {
      this.tasks.set(task.id, cloneTask(task));
    }

    for (const taskId of deleteIds) {
      this.tasks.delete(taskId);
    }

    return upserts.length;
  }

  async listContexts(): Promise<TaskContext[]> {
    return cloneContexts(
      [...this.contexts.values()].sort((left, right) => left.name.localeCompare(right.name)),
    );
  }

  async saveContext(context: TaskContext): Promise<TaskContext> {
    const timestamp = nowIso();
    const nextName = context.name.trim();

    if (!nextName) {
      throw new Error("Le nom du contexte est requis.");
    }

    const duplicate = [...this.contexts.values()].find(
      (candidate) =>
        candidate.id !== context.id &&
        candidate.name.trim().toLocaleLowerCase() === nextName.toLocaleLowerCase(),
    );

    if (duplicate) {
      throw new Error(`Le contexte "${nextName}" existe deja.`);
    }

    const previous = this.contexts.get(context.id);
    const nextContext: TaskContext = {
      id: context.id,
      name: nextName,
      createdAt: previous?.createdAt ?? context.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    this.contexts.set(nextContext.id, nextContext);
    return cloneContexts([nextContext])[0];
  }

  async listProjects(filters: ProjectFilters = {}): Promise<Project[]> {
    return filterProjects([...this.projects.values()], filters);
  }

  async saveProject(project: Project): Promise<Project> {
    return this.saveProjectInternal(project);
  }

  private saveProjectInternal(project: Project): Project {
    const timestamp = nowIso();
    const previous = project.id ? (this.projects.get(project.id) ?? null) : null;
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

    this.ensureContextsByIds(nextProject.contextIds);
    this.projects.set(nextProject.id, cloneProject(nextProject));
    this.reconcileProjects([nextProject.id]);
    return cloneProject(this.projects.get(nextProject.id)!);
  }

  async listTasks(filters: TaskFilters = {}): Promise<Task[]> {
    return filterTasks([...this.tasks.values()], filters);
  }

  async listTaskEvents(filters: TaskEventFilters = {}): Promise<TaskEvent[]> {
    const types = filters.types;
    const ledger = [...this.events.values()];
    return (filters.includeVoided ? ledger : effectiveTaskEvents(ledger))
      .filter((event) => !types || types.includes(event.type))
      .map((event) => ({
        ...event,
        metadata: { ...event.metadata },
      }))
      .sort((left, right) => left.eventAt.localeCompare(right.eventAt));
  }

  async listRecurringTaskTemplates(filters: RecurringTemplateFilters = {}) {
    return filterRecurringTemplates(
      [...this.recurringTemplates.values()].map((template) => cloneRecurringTemplate(template)),
      filters,
    );
  }

  async saveRecurringTaskTemplate(template: RecurringTaskTemplate): Promise<RecurringTaskTemplate> {
    const timestamp = nowIso();
    const previous = template.id ? (this.recurringTemplates.get(template.id) ?? null) : null;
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

    this.ensureContextsByIds(nextTemplate.contextIds);
    this.recurringTemplates.set(nextTemplate.id, cloneRecurringTemplate(nextTemplate));

    const activeTask = this.findActiveRecurringTask(nextTemplate.id);
    if (activeTask) {
      const syncedTask = syncActiveTaskWithTemplate(activeTask, nextTemplate);
      this.tasks.set(syncedTask.id, cloneTask(syncedTask));
    }

    return cloneRecurringTemplate(nextTemplate);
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

  private setTemplateStatus(
    id: string,
    status: RecurringTaskTemplate["status"],
  ): RecurringTaskTemplate {
    const template = this.getExistingRecurringTemplate(id);
    const nextTemplate = syncTemplateStatusChange(template, status);
    this.recurringTemplates.set(id, cloneRecurringTemplate(nextTemplate));
    if (status === "cancelled") {
      const activeTask = this.findActiveRecurringTask(id);
      if (activeTask) {
        this.tasks.set(activeTask.id, cancelActiveTaskForTemplate(activeTask, nowIso()));
      }
    }
    return cloneRecurringTemplate(nextTemplate);
  }

  async generateDueRecurringTasks(date: string): Promise<number> {
    const today = getTodayDate();
    const horizon = recurrenceGenerationHorizon(date, today);
    let changedCount = 0;

    for (const original of [...this.recurringTemplates.values()]) {
      if (original.status !== "active") {
        continue;
      }

      const instance = this.findRecurringInstance(original.id);
      const prepared = planRecurrencePreparation(original, instance, today, nowIso());
      if (prepared.templateChanged) {
        this.recurringTemplates.set(
          prepared.template.id,
          cloneRecurringTemplate(prepared.template),
        );
      }
      if (prepared.instanceUpdate) {
        const { previousTask, nextTask } = prepared.instanceUpdate;
        this.tasks.set(nextTask.id, cloneTask(nextTask));
        this.persistEvents(buildLifecycleEvents(previousTask, nextTask));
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

      this.ensureContextsByIds(prepared.template.contextIds);
      this.tasks.set(plan.nextTask.id, cloneTask(plan.nextTask));
      this.persistEvents(buildLifecycleEvents(plan.previousTask, plan.nextTask));

      this.recurringTemplates.set(prepared.template.id, {
        ...cloneRecurringTemplate(prepared.template),
        ...plan.templatePatch,
      });

      changedCount += 1;
    }

    return changedCount;
  }

  async promoteDueScheduledTasks(date: string): Promise<number> {
    const snapshot = [...this.tasks.values()];
    const updated = selectDueScheduledPromotions(snapshot, date, nowIso());
    this.persistPromotions(snapshot, updated);
    this.reconcileProjects(updated.map((task) => task.projectId));
    return updated.length;
  }

  private persistPromotions(snapshot: Task[], updated: Task[]): string[] {
    const previousById = new Map(snapshot.map((task) => [task.id, task] as const));

    // Promotion capture (specs/done/calendar-sync.md): synchronous, in the same block as
    // the promotion itself, through the synchronous `CalendarSyncMemoryStore` accessors.
    const calendarSyncSettings = this.calendarSync.getSettings();
    const captureActive = isCalendarSyncCaptureActive(calendarSyncSettings);

    const eventIds: string[] = [];

    for (const next of updated) {
      const previous = previousById.get(next.id) ?? null;
      this.tasks.set(next.id, cloneTask(next));
      const localEventDate = toLocalDateString(next.updatedAt);
      eventIds.push(
        ...this.persistEvents(
          buildLifecycleEvents(previous, next).map((event) => ({
            ...event,
            eventDate: localEventDate,
          })),
        ),
      );

      if (captureActive && previous) {
        const occurrenceKey = calendarOccurrenceKeyFor(previous);
        if (occurrenceKey !== null) {
          const existingLink = this.calendarSync.getLink(previous.id, occurrenceKey);
          const captureLink = buildCalendarSyncCaptureLink(
            previous,
            existingLink,
            calendarSyncSettings,
            next.updatedAt,
          );
          if (captureLink) {
            this.calendarSync.saveLink(captureLink);
          }
        }
      }
    }
    return eventIds;
  }

  async listRecurringPreviewOccurrences(rangeStart: string, rangeEnd: string) {
    return buildRecurringPreviewOccurrences(
      [...this.recurringTemplates.values()],
      [...this.tasks.values()],
      rangeStart,
      rangeEnd,
    );
  }

  async applyRecurringEditScope(
    taskId: string,
    scope: RecurringEditScope,
    changes: RecurringTaskChanges,
  ) {
    const task = this.getExistingTask(taskId);
    if (!task.recurringTemplateId) {
      return this.saveTask({
        ...task,
        ...changes,
      });
    }

    if (scope === "occurrence") {
      return this.saveTask(mergeOccurrenceEdit(task, changes));
    }

    const template = this.getExistingRecurringTemplate(task.recurringTemplateId);
    const nextTemplate = applySeriesChangesToTemplate(template, changes);
    await this.saveRecurringTaskTemplate(nextTemplate);
    const nextTask = syncActiveTaskWithTemplate(this.getExistingTask(taskId), nextTemplate);
    return this.saveTask(nextTask);
  }

  async createTask(input: CreateTaskInput): Promise<Task> {
    return this.createTaskInternal(input).task;
  }

  private createTaskInternal(input: CreateTaskInput): TaskWriteResult {
    const draft = createTaskFromInput(input);
    const nextTask = this.applyPlannedAdjustments(null, draft);
    this.assertPlannedProjectExists(nextTask);
    this.ensureContextsByIds(nextTask.contextIds);
    this.tasks.set(nextTask.id, cloneTask(nextTask));
    const eventIds = this.persistEvents(buildLifecycleEvents(null, nextTask));
    const reconciled = this.reconcileProjects([nextTask.projectId]);
    return {
      task: cloneTask(this.tasks.get(nextTask.id) ?? nextTask),
      eventIds: [...eventIds, ...reconciled.eventIds],
      sideEffects: reconciled.changes.filter((change) => change.after.id !== nextTask.id),
    };
  }

  async saveTask(task: Task): Promise<Task> {
    return this.saveTaskInternal(task).task;
  }

  private saveTaskInternal(task: Task): TaskWriteResult {
    const previous = this.tasks.get(task.id) ?? null;
    const adjusted = this.applyPlannedAdjustments(previous, task);
    const nextTask: Task = {
      ...cloneTask(adjusted),
      title: adjusted.title.trim(),
      notes: adjusted.notes.trim(),
      updatedAt: nowIso(),
    };
    // Stored as SQLite stores it: a whole number of minutes within a day, or nothing.
    const estimate = normalizeEstimate(nextTask.estimateMinutes);
    if (estimate === null) delete nextTask.estimateMinutes;
    else nextTask.estimateMinutes = estimate;
    this.assertPlannedProjectExists(nextTask);

    this.ensureContextsByIds(nextTask.contextIds);
    this.tasks.set(nextTask.id, cloneTask(nextTask));
    const eventIds = this.persistEvents(
      buildLifecycleEvents(previous ? cloneTask(previous) : null, nextTask),
    );
    const reconciled = this.reconcileProjects([previous?.projectId, nextTask.projectId]);
    return {
      task: cloneTask(this.tasks.get(nextTask.id) ?? nextTask),
      eventIds: [...eventIds, ...reconciled.eventIds],
      sideEffects: reconciled.changes.filter((change) => change.after.id !== nextTask.id),
    };
  }

  async moveTask(
    taskId: string,
    bucket: Task["bucket"],
    contextIds: string[],
    projectId?: string | null,
  ): Promise<Task> {
    const current = this.getExistingTask(taskId);
    return this.saveTask({
      ...current,
      bucket,
      contextIds: [...contextIds],
      projectId: projectId ?? current.projectId,
    });
  }

  async scheduleTask(taskId: string, scheduledFor: string | null): Promise<Task> {
    const current = this.getExistingTask(taskId);

    return this.saveTask(applyScheduleChange(current, scheduledFor));
  }

  async promotePlannedTask(taskId: string): Promise<Task> {
    const task = assertPlannedTaskActionable(taskId, this.getExistingTask(taskId));
    assertPlannedProjectActive(this.projects.get(task.projectId) ?? null);

    return this.saveTask({ ...task, bucket: "next_action" });
  }

  async movePlannedTask(taskId: string, direction: "up" | "down"): Promise<Task[]> {
    const task = assertPlannedTaskActionable(taskId, this.getExistingTask(taskId));

    const updates = swapPlannedOrder([...this.tasks.values()], taskId, direction, nowIso());
    if (!updates) {
      throw new Error(`La tache ${taskId} n'est pas planifiee et active`);
    }

    if (updates.length === 0) {
      return [cloneTask(task)];
    }

    for (const updated of updates) {
      this.tasks.set(updated.id, cloneTask(updated));
    }

    return updates.map((updated) => cloneTask(this.tasks.get(updated.id) ?? updated));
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
    return this.assistantQueue.run(() => work(this.assistantHost()));
  }

  /** The memory stand-in for a transaction: one at a time, everything restored on failure. */
  private assistantTransaction<T>(work: (host: AssistantHost) => Promise<T>): Promise<T> {
    return this.assistantQueue.run(async () => {
      const tasks = new Map(this.tasks);
      const projects = new Map(this.projects);
      const events = new Map(this.events);
      const contexts = new Map(this.contexts);
      const templates = new Map(this.recurringTemplates);
      const entries = new Map(this.entries);
      const weeklyReviews = new Map(this.weeklyReviews);
      const monthlyReviews = new Map(this.monthlyReviews);
      const weeklyObjectives = new Map(this.weeklyObjectives);
      const annualGoals = new Map(this.annualGoals);
      const memories = new Map(this.aiMemories);
      const settings = this.settings;
      const restoreJournal = this.assistantStore.snapshot();
      const restoreFinance = this.finance.snapshot();
      try {
        return await work(this.assistantHost());
      } catch (error) {
        this.tasks = tasks;
        this.projects = projects;
        this.events = events;
        this.contexts = contexts;
        this.recurringTemplates = templates;
        this.entries = entries;
        this.weeklyReviews = weeklyReviews;
        this.monthlyReviews = monthlyReviews;
        this.weeklyObjectives = weeklyObjectives;
        this.annualGoals = annualGoals;
        this.aiMemories = memories;
        this.settings = settings;
        restoreJournal();
        restoreFinance();
        throw error;
      }
    });
  }

  private assistantHost(): AssistantHost {
    return {
      store: this.assistantStore,
      finance: this.finance,
      settings: () => this.getSettings(),
      getDailyEntry: async (date) => (await this.listDailyEntryViews([date]))[0],
      patchDailyEntry: async (date, patch) => {
        this.patchDailyEntryInternal(date, patch);
      },
      getWeeklyReview: (weekStart) => this.getWeeklyReview(weekStart),
      patchWeeklyNotes: async (weekStart, notes) => {
        this.patchWeeklyReviewInternal(weekStart, { notes });
      },
      getMonthlyReview: (monthKey) => this.getMonthlyReview(monthKey),
      patchMonthlyNotes: async (monthKey, notes) => {
        this.patchMonthlyReviewInternal(monthKey, { notes });
      },
      countWeeklyObjectives: async () => this.weeklyObjectives.size,
      saveWeeklyObjective: async (objective) => this.saveWeeklyObjectiveInternal(objective),
      getAnnualGoal: async (id) => {
        const goal = this.annualGoals.get(id);
        return goal ? cloneAnnualGoal(goal) : null;
      },
      saveAnnualGoal: async (goal) => {
        this.saveAnnualGoalInternal(goal);
      },
      saveMemory: async (memory) => {
        this.saveAiMemoryInternal(memory);
      },
      savePriorities: async (slot, priorities) => {
        await this.updateSettings((current) => ({ ...current, [slot]: priorities }));
      },
      saveDayPlan: async (slot, proposal) => {
        await this.updateSettings((current) => ({ ...current, [slot]: proposal }));
      },
      getTask: async (id) => {
        const task = this.tasks.get(id);
        return task ? cloneTask(task) : null;
      },
      getProject: async (id) => {
        const project = this.projects.get(id);
        return project ? cloneProject(project) : null;
      },
      contextIds: async () => [...this.contexts.keys()],
      isInUse: async (table, id) => {
        const everyDay = { from: "0000-01-01", to: "9999-12-31" };
        const tracked = [
          ...this.timeAllocation.listEntries(everyDay),
          ...this.timeAllocation.listRules(),
        ];
        if (table === "gtd_projects") {
          return (
            [...this.tasks.values()].some((task) => task.projectId === id) ||
            [...this.recurringTemplates.values()].some((template) => template.projectId === id) ||
            tracked.some((entry) => entry.projectId === id)
          );
        }
        const settings = await this.getSettings();
        return (
          [...this.tasks.values()].some((task) => task.parentTaskId === id) ||
          [...this.pomodoroSegments.values()].some((segment) => segment.taskId === id) ||
          tracked.some((entry) => entry.taskId === id) ||
          isPickedFrom(settings, id, getTodayDate())
        );
      },
      createTask: async (input) => this.createTaskInternal(input),
      promoteIfDue: async (task) => {
        const [next] = selectDueScheduledPromotions([task], getTodayDate(), nowIso());
        if (!next) return { task, eventIds: [], sideEffects: [] };
        const eventIds = this.persistPromotions([task], [next]);
        const reconciled = this.reconcileProjects([next.projectId]);
        return {
          task: cloneTask(this.tasks.get(next.id) ?? next),
          eventIds: [...eventIds, ...reconciled.eventIds],
          sideEffects: reconciled.changes.filter((change) => change.after.id !== next.id),
        };
      },
      saveTask: async (task) => this.saveTaskInternal(task),
      closeTask: async (task, status) => this.closeTaskInternal(task, status),
      createProject: async (input) => this.saveProjectInternal(createProjectDraft(input)),
      restoreTask: async (task) => {
        this.tasks.set(task.id, cloneTask(task));
      },
      restoreProject: async (project) => {
        this.saveProjectInternal(project);
      },
      deleteTask: async (id) => {
        this.tasks.delete(id);
      },
      deleteProject: async (id) => {
        this.projects.delete(id);
      },
      voidEvents: async (eventIds) => {
        const wanted = new Set(eventIds);
        this.persistEvents(
          buildVoidEvents([...this.events.values()].filter((event) => wanted.has(event.id))),
        );
      },
      reconcileProjects: async (projectIds) => {
        this.reconcileProjects(projectIds);
      },
    };
  }

  private closeTaskInternal(
    current: Task,
    status: "completed" | "cancelled",
    completedAt = nowIso(),
  ): TaskWriteResult {
    const result = this.saveTaskInternal({
      ...current,
      status,
      completedAt: status === "completed" ? completedAt : null,
    });
    if (current.recurringTemplateId) {
      const template = this.getExistingRecurringTemplate(current.recurringTemplateId);
      this.recurringTemplates.set(
        current.recurringTemplateId,
        planTemplateUpdateOnTaskClose(template, current, status, nowIso()),
      );
    }
    return result;
  }

  async completeTask(taskId: string, completedAt = nowIso()): Promise<Task> {
    return this.closeTaskInternal(this.getExistingTask(taskId), "completed", completedAt).task;
  }

  async cancelTask(taskId: string): Promise<Task> {
    return this.closeTaskInternal(this.getExistingTask(taskId), "cancelled").task;
  }

  async clearPastRecurrences(taskId: string): Promise<Task> {
    const current = this.getExistingTask(taskId);
    return this.saveTask({
      ...current,
      pendingPastRecurrences: 0,
    });
  }

  async generateDailyRelationshipTasks(date: string): Promise<number> {
    let createdCount = 0;
    await this.updateSettings((current) => {
      const plan = buildDailyRelationshipDrawPlan(date, current, [...this.tasks.values()]);
      const snapshot = {
        tasks: new Map(this.tasks),
        contexts: new Map(this.contexts),
        events: new Map(this.events),
        projects: new Map(this.projects),
      };
      try {
        // No await: the active-task check, inserts, and settings update cannot interleave.
        for (const input of plan.taskInputs) this.createTaskInternal(input);
        createdCount = plan.taskInputs.length;
        return plan.settings;
      } catch (error) {
        Object.assign(this, snapshot);
        throw error;
      }
    });
    return createdCount;
  }

  async reconcileDay(date: string, now?: string): Promise<ReconcileDayResult> {
    return reconcileGtdDay(this, date, now);
  }

  async computeDailyTaskStats(date: string): Promise<DailyTaskStats> {
    return buildDailyTaskStats([...this.tasks.values()], this.effectiveEvents(), date);
  }

  async getDailyTaskBreakdown(date: string) {
    return buildDailyTaskBreakdown([...this.tasks.values()], this.effectiveEvents(), date);
  }

  async applyWeeklyCarryover(weekStartDate: string): Promise<number> {
    const nextEvents = buildCarryoverEvents(
      [...this.tasks.values()],
      [...this.events.values()],
      weekStartDate,
    );
    this.persistEvents(nextEvents);
    return nextEvents.length;
  }

  async getPomodoroState(): Promise<PomodoroState> {
    return buildPomodoroState(
      [...this.pomodoroSessions.values()],
      [...this.pomodoroSegments.values()],
    );
  }

  async startPomodoro(options: PomodoroStartOptions = {}): Promise<PomodoroState> {
    await this.completeExpiredPomodoroSessions();
    const state = await this.getPomodoroState();

    if (state.activeSession) {
      return state;
    }

    const startedAt = nowIso();
    const { session, segmentsToUpsert } = startSession(state, options, startedAt);
    this.pomodoroSessions.set(session.id, session);
    for (const segment of segmentsToUpsert) {
      this.pomodoroSegments.set(segment.id, segment);
    }

    return this.getPomodoroState();
  }

  async stopPomodoroSession(
    sessionId: string,
    status: "completed" | "cancelled",
    at = nowIso(),
  ): Promise<PomodoroState> {
    const session = requirePomodoroSession(this.pomodoroSessions.get(sessionId), sessionId);

    if (session.status !== "running" && session.status !== "paused") {
      return this.getPomodoroState();
    }

    const openSegments = [...this.pomodoroSegments.values()].filter(
      (segment) => segment.sessionId === sessionId && segment.endedAt === null,
    );
    const transition = stopSession(session, openSegments, status, at);
    this.pomodoroSessions.set(sessionId, transition.session);
    for (const segment of transition.segmentsToUpsert) {
      this.pomodoroSegments.set(segment.id, segment);
    }

    return this.getPomodoroState();
  }

  async pausePomodoroSession(sessionId: string, at = nowIso()): Promise<PomodoroState> {
    const session = requirePomodoroSession(this.pomodoroSessions.get(sessionId), sessionId);

    if (session.status !== "running") {
      return this.getPomodoroState();
    }

    const openSegments = [...this.pomodoroSegments.values()].filter(
      (segment) => segment.sessionId === sessionId && segment.endedAt === null,
    );
    const transition = pauseSession(session, openSegments, at);
    this.pomodoroSessions.set(sessionId, transition.session);
    for (const segment of transition.segmentsToUpsert) {
      this.pomodoroSegments.set(segment.id, segment);
    }

    return this.getPomodoroState();
  }

  async resumePomodoroSession(sessionId: string, at = nowIso()): Promise<PomodoroState> {
    const session = requirePomodoroSession(this.pomodoroSessions.get(sessionId), sessionId);

    if (session.status !== "paused") {
      return this.getPomodoroState();
    }

    const latestSegment =
      session.kind === "focus"
        ? [...this.pomodoroSegments.values()]
            .filter((segment) => segment.sessionId === sessionId)
            .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
            .at(-1)
        : null;
    const transition = resumeSession(session, latestSegment, at);
    this.pomodoroSessions.set(sessionId, transition.session);
    for (const segment of transition.segmentsToUpsert) {
      this.pomodoroSegments.set(segment.id, segment);
    }

    return this.getPomodoroState();
  }

  async completeExpiredPomodoroSessions(now = nowIso()): Promise<PomodoroState> {
    const expiredRunningSessions = [...this.pomodoroSessions.values()].filter(
      (session) =>
        session.status === "running" &&
        new Date(session.endsAt).getTime() <= new Date(now).getTime(),
    );

    for (const session of expiredRunningSessions) {
      await this.stopPomodoroSession(session.id, "completed", session.endsAt);
    }

    const afterExpiry = [...this.pomodoroSessions.values()];
    for (const sessionId of getPomodoroRunningBreakSessionIdsToAutoCompleteWhenReset(
      afterExpiry,
      now,
    )) {
      await this.stopPomodoroSession(sessionId, "completed", now);
    }

    return this.getPomodoroState();
  }

  async switchPomodoroTask(
    sessionId: string,
    taskId: string | null,
    title: string | null = null,
    changedAt = nowIso(),
  ): Promise<PomodoroState> {
    const session = requirePomodoroSession(this.pomodoroSessions.get(sessionId), sessionId);

    if (session.kind !== "focus" || (session.status !== "running" && session.status !== "paused")) {
      return this.getPomodoroState();
    }

    const sessionSegments = [...this.pomodoroSegments.values()].filter(
      (segment) => segment.sessionId === sessionId,
    );

    const transition = switchSessionTask(session, sessionSegments, taskId, title, changedAt);
    if (!transition) {
      return this.getPomodoroState();
    }
    for (const segmentId of transition.segmentIdsToDelete ?? []) {
      this.pomodoroSegments.delete(segmentId);
    }
    for (const segment of transition.segmentsToUpsert) {
      this.pomodoroSegments.set(segment.id, segment);
    }
    return this.getPomodoroState();
  }

  async listPomodoroSessions(date: string) {
    return this.listPomodoroSessionsBetween(date, date);
  }

  async listPomodoroSessionsBetween(startDate: string, endDate: string) {
    return buildPomodoroSessionDetails(
      [...this.pomodoroSessions.values()].filter(
        (session) => session.date >= startDate && session.date <= endDate,
      ),
      [...this.pomodoroSegments.values()],
    );
  }

  async listPomodoroTaskSummaries(date: string, now = nowIso()) {
    return buildPomodoroTaskSummaries(
      [...this.pomodoroSessions.values()],
      [...this.pomodoroSegments.values()],
      [...this.tasks.values()],
      date,
      now,
    );
  }

  async computeDailyPomodoroStats(date: string) {
    return computeDailyPomodoroStats([...this.pomodoroSessions.values()], date);
  }

  private getExistingRecurringTemplate(templateId: string): RecurringTaskTemplate {
    const template = this.recurringTemplates.get(templateId);
    if (!template) {
      throw new Error(`Template recurrent ${templateId} introuvable`);
    }

    return cloneRecurringTemplate(template);
  }

  private findRecurringInstance(templateId: string): Task | null {
    const task = this.tasks.get(`recurring-task:${templateId}`);
    if (!task?.isRecurringInstance || task.recurringTemplateId !== templateId) {
      return null;
    }

    return cloneTask(task);
  }

  private findActiveRecurringTask(templateId: string): Task | null {
    const task = [...this.tasks.values()].find(
      (candidate) =>
        candidate.recurringTemplateId === templateId &&
        candidate.isRecurringInstance &&
        candidate.status === "active",
    );

    return task ? cloneTask(task) : null;
  }

  seed(entries: DailyEntry[]): void {
    for (const entry of entries) {
      this.entries.set(entry.date, entry);
    }
  }

  ensureEntry(date: string): DailyEntry {
    const current = this.entries.get(date) ?? createEmptyDailyEntry(date);
    this.entries.set(date, current);
    return current;
  }

  private effectiveEvents(): TaskEvent[] {
    return effectiveTaskEvents([...this.events.values()]);
  }

  /** Pure decoration over the current in-memory snapshot; never reconciles or writes. */
  private async decorateEntries(entries: DailyEntry[]): Promise<DailyEntry[]> {
    const healthDays = await loadHealthDays(
      this,
      entries.map((entry) => entry.date),
    );
    return decorateDailyEntries(entries, {
      healthDays,
      tasks: [...this.tasks.values()],
      events: this.effectiveEvents(),
      sessions: [...this.pomodoroSessions.values()],
    });
  }

  private getExistingTask(taskId: string): Task {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new Error(`Task ${taskId} introuvable`);
    }

    return cloneTask(task);
  }

  private applyPlannedAdjustments(previous: Task | null, requested: Task): Task {
    return adjustPlannedFieldsForSave(previous, requested, [...this.tasks.values()]);
  }

  /**
   * A Planned task must reference a project that actually exists; a stale or unknown id
   * would silently become an orphaned, never-promoted Planned task (reconciliation no-ops
   * when the project lookup returns null).
   */
  private assertPlannedProjectExists(task: Task): void {
    if (task.bucket !== "planned" || !task.projectId) {
      return;
    }

    if (!this.projects.has(task.projectId)) {
      throw new Error(`Le projet ${task.projectId} est introuvable`);
    }
  }

  /** Deduplicates project ids and reconciles each once; used after every task mutation. */
  private reconcileProjects(projectIds: Array<string | null | undefined>): ReconcileProjectsResult {
    const uniqueIds = [...new Set(projectIds.filter((id): id is string => Boolean(id)))];
    const result: ReconcileProjectsResult = { eventIds: [], changes: [] };
    for (const projectId of uniqueIds) {
      const outcome = this.reconcileProjectNextAction(projectId);
      result.eventIds.push(...outcome.eventIds);
      result.changes.push(...outcome.changes);
    }
    return result;
  }

  /** Promotes at most one planned task when eligible, then compacts the planned queue. */
  private reconcileProjectNextAction(projectId: string): ReconcileProjectsResult {
    const project = this.projects.get(projectId) ?? null;
    const tasksSnapshot = [...this.tasks.values()];
    const outcome = reconcileProjectPlannedTasks(tasksSnapshot, project, nowIso());

    const result: ReconcileProjectsResult = { eventIds: [], changes: [] };
    if (outcome.updatedTasks.length === 0) {
      return result;
    }

    const previousById = new Map(tasksSnapshot.map((task) => [task.id, task] as const));

    for (const updated of outcome.updatedTasks) {
      const previous = previousById.get(updated.id) ?? null;
      this.tasks.set(updated.id, cloneTask(updated));
      if (previous) result.changes.push({ before: cloneTask(previous), after: cloneTask(updated) });

      if (updated.id === outcome.promotedTaskId && previous) {
        // Auto-promotion lifecycle events must use the local calendar date, never a UTC
        // slice of the instant timestamp: near local midnight those diverge by a day.
        const localEventDate = toLocalDateString(updated.updatedAt);
        result.eventIds.push(
          ...this.persistEvents(
            buildLifecycleEvents(cloneTask(previous), updated).map((event) => ({
              ...event,
              eventDate: localEventDate,
            })),
          ),
        );
      }
    }
    return result;
  }

  /** Returns the ids actually inserted (a dedupe key or id already present is skipped). */
  private persistEvents(events: TaskEvent[]): string[] {
    const inserted: string[] = [];
    for (const event of events) {
      if (this.events.has(event.id)) continue;
      let dedupeKey = event.dedupeKey;
      if (dedupeKey) {
        const all = [...this.events.values()];
        if (all.some((candidate) => candidate.dedupeKey === dedupeKey)) {
          dedupeKey = freeDedupeKey(
            event,
            all.filter((candidate) => candidate.taskId === event.taskId),
          );
          if (dedupeKey === null || all.some((candidate) => candidate.dedupeKey === dedupeKey)) {
            continue;
          }
        }
      }

      this.events.set(event.id, {
        ...event,
        dedupeKey,
        metadata: { ...event.metadata },
      });
      inserted.push(event.id);
    }
    return inserted;
  }

  private ensureContextsByIds(contextIds: string[]): void {
    for (const contextId of contextIds) {
      if (this.contexts.has(contextId)) {
        continue;
      }

      const name = contextId.startsWith("context:")
        ? contextId.slice("context:".length).replace(/-/g, " ")
        : contextId;
      const timestamp = nowIso();
      this.contexts.set(contextId, {
        id: contextId,
        name,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }
  }

  ensureContext(name: string): TaskContext {
    const id = buildContextId(name);
    const existing = this.contexts.get(id);
    if (existing) {
      return existing;
    }

    const context: TaskContext = {
      id,
      name,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.contexts.set(id, context);
    return context;
  }

  // --- Finance (Phase 4) ----------------------------------------------------------------

  async reclassifyFinancePending() {
    return Promise.resolve(this.finance.reclassifyPending());
  }

  // --- Finance (Phase 8 — AI categorization) --------------------------------------------

  async listFinanceUnknownMerchants(limit?: number) {
    return Promise.resolve(this.finance.listUnknownMerchants(limit));
  }

  async applyFinanceCategorizationResults(
    input: import("../../domain/finance").ApplyFinanceCategorizationResultsInput,
  ) {
    return Promise.resolve(this.finance.applyCategorizationResults(input));
  }

  async revertFinanceCategoryBackfill(
    entries: import("../../domain/finance").FinanceCategoryBackfillEntry[],
  ) {
    return Promise.resolve(this.finance.revertCategoryBackfill(entries));
  }

  // --- Finance (Phase 5 — Budget) -------------------------------------------------------

  async getFinanceBudgetMonth(monthKey: string) {
    return Promise.resolve(this.finance.getBudgetMonth(monthKey));
  }

  async setFinanceBudgetAssignment(monthKey: string, categoryId: string, assignedMinor: number) {
    return Promise.resolve(this.finance.setBudgetAssignment(monthKey, categoryId, assignedMinor));
  }

  async setFinanceCategoryOverspendPolicy(
    monthKey: string,
    categoryId: string,
    policy: import("../../domain/finance").FinanceOverspendPolicy,
  ) {
    return Promise.resolve(this.finance.setCategoryOverspendPolicy(monthKey, categoryId, policy));
  }

  async computeFinanceBudgetState(monthKey: string, baseCurrency: string) {
    return Promise.resolve(this.finance.computeBudgetState(monthKey, baseCurrency));
  }

  async applyFinanceCoverOverspending(
    monthKey: string,
    baseCurrency: string,
    fromCategoryId: string,
    toCategoryId: string,
  ) {
    return Promise.resolve(
      this.finance.applyCoverOverspending(monthKey, baseCurrency, fromCategoryId, toCategoryId),
    );
  }

  async computeFinanceCoverOverspending(
    monthKey: string,
    baseCurrency: string,
    fromCategoryId: string,
    toCategoryId: string,
  ) {
    return Promise.resolve(
      this.finance.computeCoverOverspending(monthKey, baseCurrency, fromCategoryId, toCategoryId),
    );
  }

  async setFinanceBudgetMonthClosed(monthKey: string, closed: boolean) {
    return Promise.resolve(this.finance.setBudgetMonthClosed(monthKey, closed));
  }

  async setFinanceBudgetReadyToAssignNote(monthKey: string, note: string | null) {
    return Promise.resolve(this.finance.setBudgetReadyToAssignNote(monthKey, note));
  }

  // --- Finance (Phase 6 — Tracking, reports, recurring, net worth) ---------------------

  async computeFinanceNetWorth(asOfDate: string) {
    const settings = await this.getSettings();
    return Promise.resolve(this.finance.computeNetWorth(asOfDate, settings.financeBaseCurrency));
  }

  async listFinanceNetWorthHistory() {
    const settings = await this.getSettings();
    return Promise.resolve(this.finance.listNetWorthHistory(settings.financeBaseCurrency));
  }

  async computeFinanceCashFlow(monthKey: string) {
    const settings = await this.getSettings();
    return Promise.resolve(this.finance.computeCashFlow(monthKey, settings.financeBaseCurrency));
  }

  async computeFinanceCategorySpend(
    range: import("../../domain/finance/reports").FinanceDateRange,
    groupBy: import("../../domain/finance/reports").FinanceReportGroupBy,
  ) {
    const settings = await this.getSettings();
    return Promise.resolve(
      this.finance.computeCategorySpend(range, groupBy, settings.financeBaseCurrency),
    );
  }

  async listFinanceCategorySpendDrilldown(
    range: import("../../domain/finance/reports").FinanceDateRange,
    groupBy: import("../../domain/finance/reports").FinanceReportGroupBy,
    key: string,
  ) {
    const settings = await this.getSettings();
    return Promise.resolve(
      this.finance.listCategorySpendDrilldown(range, groupBy, key, settings.financeBaseCurrency),
    );
  }

  async computeFinanceMerchantSpend(
    range: import("../../domain/finance/reports").FinanceDateRange,
    limit: number,
  ) {
    const settings = await this.getSettings();
    return Promise.resolve(
      this.finance.computeMerchantSpend(range, limit, settings.financeBaseCurrency),
    );
  }

  async computeFinancePersonSpend(range: import("../../domain/finance/reports").FinanceDateRange) {
    const settings = await this.getSettings();
    return Promise.resolve(this.finance.computePersonSpend(range, settings.financeBaseCurrency));
  }

  async computeFinanceTrend(
    range: import("../../domain/finance/reports").FinanceDateRange,
    granularity: import("../../domain/finance/reports").FinanceTrendGranularity,
  ) {
    const settings = await this.getSettings();
    return Promise.resolve(
      this.finance.computeTrend(range, granularity, settings.financeBaseCurrency),
    );
  }

  async computeFinanceMonthOverMonth(
    currentRange: import("../../domain/finance/reports").FinanceDateRange,
    previousRange: import("../../domain/finance/reports").FinanceDateRange,
    groupBy: import("../../domain/finance/reports").FinanceReportGroupBy,
  ) {
    const settings = await this.getSettings();
    return Promise.resolve(
      this.finance.computeMonthOverMonth(
        currentRange,
        previousRange,
        groupBy,
        settings.financeBaseCurrency,
      ),
    );
  }

  async listFinanceRecurringSeries(
    status?: import("../../domain/finance").FinanceRecurringSeries["status"],
  ) {
    return Promise.resolve(this.finance.listRecurringSeries(status));
  }

  async saveFinanceRecurringSeries(series: import("../../domain/finance").FinanceRecurringSeries) {
    return Promise.resolve(this.finance.saveRecurringSeries(series));
  }

  async detectFinanceRecurringSeries() {
    return Promise.resolve(this.finance.detectRecurringSeries(getTodayDate()));
  }

  async snapshotFinanceAccountBalances(asOfDate: string) {
    return Promise.resolve(this.finance.snapshotAccountBalances(asOfDate));
  }

  async applyFinanceStatementBalance(
    input: import("../../domain/finance").ApplyFinanceStatementBalanceInput,
  ) {
    return Promise.resolve(this.finance.applyStatementBalance(input));
  }

  async listFinanceAccountBalanceSnapshots(accountId: string) {
    return Promise.resolve(this.finance.listAccountBalanceSnapshots(accountId));
  }

  async listFinanceLatestTransactionDates() {
    return Promise.resolve(this.finance.listLatestTransactionDates());
  }

  // --- Finance (Phase 7 — Forecasting and proactive alerts) -----------------------------

  async buildFinanceSnapshot(asOfDate: string) {
    const settings = await this.getSettings();
    return Promise.resolve(
      this.finance.buildSnapshot(
        asOfDate,
        settings.financeSafetyBufferMinor,
        settings.financeBaseCurrency,
      ),
    );
  }

  async computeFinanceForecast(asOfDate: string) {
    const settings = await this.getSettings();
    return Promise.resolve(
      this.finance.computeForecast(
        asOfDate,
        settings.financeSafetyBufferMinor,
        settings.financeBaseCurrency,
      ),
    );
  }

  async listNotifiedFinanceAlertKeys(onDate: string) {
    return Promise.resolve(this.finance.listNotifiedFinanceAlertKeys(onDate));
  }

  async recordFinanceAlertNotifications(onDate: string, alertKeys: string[]) {
    this.finance.recordFinanceAlertNotifications(onDate, alertKeys);
    return Promise.resolve();
  }

  // --- Calendar sync (Phase 0) -----------------------------------------------------------

  async getCalendarSyncSettings(): Promise<CalendarSyncSettings> {
    return Promise.resolve(this.calendarSync.getSettings());
  }

  async saveCalendarSyncSettings(settings: CalendarSyncSettings): Promise<CalendarSyncSettings> {
    return Promise.resolve(this.calendarSync.saveSettings(settings));
  }

  async listCalendarSyncLinks(): Promise<CalendarSyncLink[]> {
    return Promise.resolve(this.calendarSync.listLinks());
  }

  async getCalendarSyncLink(
    taskId: string,
    occurrenceKey: string,
  ): Promise<CalendarSyncLink | null> {
    return Promise.resolve(this.calendarSync.getLink(taskId, occurrenceKey));
  }

  async saveCalendarSyncLink(link: CalendarSyncLink): Promise<CalendarSyncLink> {
    return Promise.resolve(this.calendarSync.saveLink(link));
  }

  async deleteCalendarSyncLink(taskId: string, occurrenceKey: string): Promise<void> {
    this.calendarSync.deleteLink(taskId, occurrenceKey);
    return Promise.resolve();
  }

  async detachCalendarSyncLink(
    taskId: string,
    occurrenceKey: string,
    reason: CalendarSyncDetachReason,
  ): Promise<void> {
    this.calendarSync.detachLink(taskId, occurrenceKey, reason, nowIso());
    return Promise.resolve();
  }

  async clearCalendarSyncLinks(): Promise<void> {
    this.calendarSync.clearLinks();
    return Promise.resolve();
  }

  async listTimeEntries(range: { from: string; to: string }): Promise<TimeEntry[]> {
    return this.timeAllocation.listEntries(range);
  }

  async confirmTimeEntries(drafts: readonly TimeEntryDraft[]): Promise<TimeEntry[]> {
    return this.timeAllocation.confirmEntries(drafts);
  }

  async deleteTimeEntry(id: string): Promise<void> {
    this.timeAllocation.deleteEntry(id);
  }

  async deleteTimeEntryBatch(batchId: string): Promise<number> {
    return this.timeAllocation.deleteBatch(batchId);
  }

  async purgeTimeEntryEvidence(beforeDate: string): Promise<number> {
    return this.timeAllocation.purgeEvidence(beforeDate);
  }

  async listTimeAllocationRules(): Promise<TimeAllocationRule[]> {
    return this.timeAllocation.listRules();
  }

  async saveTimeAllocationRule(input: TimeAllocationRuleInput): Promise<TimeAllocationRule> {
    return this.timeAllocation.saveRule(input);
  }

  async deleteTimeAllocationRule(id: string): Promise<void> {
    this.timeAllocation.deleteRule(id);
  }

  async listHealthDailyRecords(range: {
    from: string;
    to: string;
    source?: HealthSource;
  }): Promise<HealthDailyRecord[]> {
    return Promise.resolve(this.health.listRecords(range));
  }

  async upsertHealthDailyRecords(records: readonly HealthDailyRecord[]): Promise<void> {
    this.health.upsertRecords(records);
    return Promise.resolve();
  }

  async deleteHealthDailyRecords(source: HealthSource): Promise<void> {
    this.health.deleteRecords(source);
    return Promise.resolve();
  }

  async getHealthConnection(source: HealthSource): Promise<HealthConnection> {
    return Promise.resolve(this.health.getConnection(source));
  }

  async listHealthConnections(): Promise<HealthConnection[]> {
    return Promise.resolve(this.health.listConnections());
  }

  async saveHealthConnection(connection: HealthConnection): Promise<HealthConnection> {
    return Promise.resolve(this.health.saveConnection(connection));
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

  // --- Multi-device sync ------------------------------------------------------------------
  // Browser preview is non-persistent, so there is nothing to sync and no identity to keep.

  async getSyncStatus(): Promise<SyncStatus> {
    return { supported: false };
  }

  async ensureSyncIdentity(_input: { deviceId: string; deviceName: string }): Promise<never> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async enableSyncCapture(_options?: SyncBackfillOptions): Promise<SyncCaptureEnableResult> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async uninstallSyncChangeTracking(): Promise<void> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async listSyncConflicts(): Promise<SyncConflict[]> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async resolveSyncConflict(_id: string, _resolution: SyncConflictResolution): Promise<void> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async continueSyncCaptureBackfill(
    _options?: SyncBackfillContinueOptions,
  ): Promise<SyncBackfillOutcome> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async listSyncChanges(_domain: SyncDomain): Promise<SyncChangeSet> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async applySyncBundle(
    _domain: SyncDomain,
    _changeSet: SyncChangeSet,
    _options?: SyncApplyOptions,
  ): Promise<SyncApplyResult> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async recordSyncPeerApplied(_input: SyncPeerAppliedInput): Promise<void> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async markSyncPublished(_changeCounterAtRead: number): Promise<SyncPublishMark> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async inspectSyncProfileData(
    _options?: InspectProfileDataOptions,
  ): Promise<ProfileDataInspection> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async readSyncPublishCounters(): Promise<SyncPublishCounters | null> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async readSyncSnapshot(_domain: SyncDomain): Promise<SyncSnapshot> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async queueSyncRepublish(): Promise<void> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }

  async recordSyncFirstMergeBackup(_path: string): Promise<void> {
    throw new Error(SYNC_UNAVAILABLE_IN_PREVIEW_MESSAGE);
  }
}
