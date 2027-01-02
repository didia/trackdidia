import { createEmptyAnnualGoal } from "../../domain/annual-goals";
import type { AcceptEffect } from "../ai/proposals/accept-effect";
import { applyCoachProposal, type ProposalApplyContext } from "../ai/proposals/apply-proposal";
import { gtdAcceptEffectFromProposal } from "../ai/proposals/accept-effect";
import { afterEach, vi } from "vitest";
import { defaultCalendarSyncSettings } from "../../domain/calendar-sync";
import { createEmptyDailyEntry, defaultAppSettings } from "../../domain/daily-entry";
import {
  defaultHealthMergePreferences,
  type HealthDailyRecord,
  type HealthSource,
} from "../../domain/health";
import type { TimeEntryDraft } from "../../domain/time-allocation/types";
import { buildCalendarSyncSignatureForTask } from "../calendar/eligibility";
import type {
  FinanceAccount,
  FinanceImportRow,
  FinancePerson,
  FinanceTransaction,
  FinanceTransactionSplit,
} from "../../domain/finance";
import { createEmptyMonthlyReview } from "../../domain/monthly-review";
import type { MidWeekLaggingSnapshot } from "../../domain/mid-week-review";
import type { CatalogVerse, RescueTimeSnapshotCacheEntry } from "../../domain/types";
import { createEmptyWeeklyReview } from "../../domain/weekly-review";
import { getTodayDate } from "../date";
import { addDays } from "../date";
import { loadVerseCatalog } from "../pastor/verse-catalog";
import type { AppRepository } from "./repository";
import { loadDecoratedWeekEntries } from "./week-entries";

/**
 * Implementation-agnostic behavioral spec for any `AppRepository`. Run this against every
 * repository implementation (see `memory-repository.test.ts` and
 * `tauri-sqlite-repository.test.ts`) so behavioral drift between implementations is caught by
 * the test suite instead of by review (docs/architecture.md's "Repository parity", issue #106).
 *
 * `factory` must return a repository that is already `initialize()`-d and backed by an
 * isolated store (a fresh in-memory Map, or a fresh `:memory:`/temp-file SQLite database) —
 * never a shared or on-disk app database.
 */
export const describeRepositoryContract = (name: string, factory: () => Promise<AppRepository>) => {
  describe(name, () => {
    describe("time allocation", () => {
      const draft = (
        start: string,
        end: string,
        overrides: Partial<TimeEntryDraft> = {},
      ): TimeEntryDraft => ({
        date: start.slice(0, 10),
        startAt: start,
        endAt: end,
        projectId: "p-atlas",
        taskId: null,
        kind: "work",
        reason: "rule",
        reasonDetail: "domain: linear.app",
        confidence: "high",
        signals: { "domain:linear.app": 600 },
        evidence: {
          apps: ["terminal"],
          domains: ["linear.app"],
          titles: ["ATL-1"],
          channels: [],
          repos: [],
          files: [],
          commits: [],
        },
        ...overrides,
      });
      const range = { from: "2026-11-01", to: "2026-11-30" };

      it("stores a confirmed batch and returns it ordered by start", async () => {
        const repository = await factory();
        const saved = await repository.confirmTimeEntries([
          draft("2026-11-10T15:00:00.000Z", "2026-11-10T15:30:00.000Z"),
          draft("2026-11-10T14:00:00.000Z", "2026-11-10T15:00:00.000Z", {
            kind: "ignored",
            projectId: "p-atlas",
            evidence: null,
          }),
        ]);
        expect(new Set(saved.map((entry) => entry.batchId)).size).toBe(1);
        const listed = await repository.listTimeEntries(range);
        expect(listed).toEqual(saved);
        expect(listed.map((entry) => [entry.kind, entry.projectId])).toEqual([
          ["ignored", null],
          ["work", "p-atlas"],
        ]);
        expect(listed[1].signals).toEqual({ "domain:linear.app": 600 });
        expect(listed[1].evidence?.titles).toEqual(["ATL-1"]);
        await expect(
          repository.listTimeEntries({ from: "2026-12-01", to: "2026-12-31" }),
        ).resolves.toEqual([]);
      });

      it("rejects overlaps with stored entries and within a batch, writing nothing", async () => {
        const repository = await factory();
        const first = await repository.confirmTimeEntries([
          draft("2026-11-10T14:00:00.000Z", "2026-11-10T15:00:00.000Z"),
        ]);
        await expect(
          repository.confirmTimeEntries([
            draft("2026-11-10T16:00:00.000Z", "2026-11-10T17:00:00.000Z"),
            draft("2026-11-10T14:55:00.000Z", "2026-11-10T15:30:00.000Z"),
          ]),
        ).rejects.toThrow("time_entry_overlap");
        await expect(
          repository.confirmTimeEntries([
            draft("2026-11-11T14:00:00.000Z", "2026-11-11T15:00:00.000Z"),
            draft("2026-11-11T14:30:00.000Z", "2026-11-11T14:45:00.000Z"),
          ]),
        ).rejects.toThrow("time_entry_overlap");
        await expect(repository.listTimeEntries(range)).resolves.toEqual(first);
        // Touching is not overlapping.
        await expect(
          repository.confirmTimeEntries([
            draft("2026-11-10T15:00:00.000Z", "2026-11-10T15:05:00.000Z"),
          ]),
        ).resolves.toHaveLength(1);
      });

      it("rejects invalid ranges and work without a target", async () => {
        const repository = await factory();
        await expect(
          repository.confirmTimeEntries([
            draft("2026-11-10T15:00:00.000Z", "2026-11-10T15:00:00.000Z"),
          ]),
        ).rejects.toThrow("invalid_time_entry_range");
        await expect(
          repository.confirmTimeEntries([
            draft("2026-11-10T15:00:00.000Z", "2026-11-10T15:05:00.000Z", { projectId: null }),
          ]),
        ).rejects.toThrow("time_entry_target_required");
        await expect(repository.listTimeEntries(range)).resolves.toEqual([]);
      });

      it("deletes one entry or a whole batch", async () => {
        const repository = await factory();
        const batch = await repository.confirmTimeEntries([
          draft("2026-11-10T14:00:00.000Z", "2026-11-10T14:30:00.000Z"),
          draft("2026-11-10T14:30:00.000Z", "2026-11-10T15:00:00.000Z"),
        ]);
        const other = await repository.confirmTimeEntries([
          draft("2026-11-10T16:00:00.000Z", "2026-11-10T16:30:00.000Z"),
        ]);
        await repository.deleteTimeEntry(batch[0].id);
        await expect(repository.listTimeEntries(range)).resolves.toHaveLength(2);
        await expect(repository.deleteTimeEntryBatch(batch[0].batchId)).resolves.toBe(1);
        await expect(repository.listTimeEntries(range)).resolves.toEqual(other);
      });

      it("purges evidence strictly before the cutoff date and keeps the entries", async () => {
        const repository = await factory();
        await repository.confirmTimeEntries([
          draft("2026-11-01T14:00:00.000Z", "2026-11-01T14:30:00.000Z"),
          draft("2026-11-10T14:00:00.000Z", "2026-11-10T14:30:00.000Z"),
        ]);
        await expect(repository.purgeTimeEntryEvidence("2026-11-10")).resolves.toBe(1);
        await expect(repository.purgeTimeEntryEvidence("2026-11-10")).resolves.toBe(0);
        const [old, recent] = await repository.listTimeEntries(range);
        expect(old.evidence).toBeNull();
        expect(old.signals).toEqual({ "domain:linear.app": 600 });
        expect(recent.evidence).not.toBeNull();
      });

      it("saves, replaces, disables and deletes rules", async () => {
        const repository = await factory();
        const rule = await repository.saveTimeAllocationRule({
          field: "domain",
          pattern: " linear.app ",
          action: "assign",
          projectId: "p-atlas",
        });
        expect(rule).toMatchObject({ pattern: "linear.app", enabled: true, taskId: null });
        const replaced = await repository.saveTimeAllocationRule({
          field: "domain",
          pattern: "Linear.app",
          action: "ignore",
          projectId: "p-atlas",
        });
        expect(replaced.id).toBe(rule.id);
        expect(replaced.projectId).toBeNull();
        await repository.saveTimeAllocationRule({ ...replaced, enabled: false });
        await expect(repository.listTimeAllocationRules()).resolves.toMatchObject([
          { id: rule.id, enabled: false, action: "ignore" },
        ]);
        await expect(
          repository.saveTimeAllocationRule({ field: "app", pattern: " ", action: "ignore" }),
        ).rejects.toThrow("rule_pattern_required");
        await expect(
          repository.saveTimeAllocationRule({ field: "app", pattern: "x", action: "assign" }),
        ).rejects.toThrow("rule_target_required");
        await repository.deleteTimeAllocationRule(rule.id);
        await expect(repository.listTimeAllocationRules()).resolves.toEqual([]);
      });
    });

    describe("health sources", () => {
      const row = (
        source: HealthSource,
        date: string,
        overrides: Partial<HealthDailyRecord> = {},
      ): HealthDailyRecord => ({
        source,
        date,
        sleepMinutes: null,
        sleepStart: null,
        sleepEnd: null,
        sleepStages: null,
        sleepEfficiency: null,
        sleepScore: null,
        readinessScore: null,
        hrvMs: null,
        restingHeartRate: null,
        steps: null,
        activeCalories: null,
        totalCalories: null,
        weightKg: null,
        sourceUpdatedAt: null,
        fetchedAt: "2026-12-02T08:00:00.000Z",
        ...overrides,
      });
      const range = { from: "2026-12-01", to: "2026-12-31" };

      it("round-trips every field, including stages and nulls", async () => {
        const repository = await factory();
        const full = row("oura", "2026-12-01", {
          sleepMinutes: 421.5,
          sleepStart: "2026-11-30T23:05:00.000Z",
          sleepEnd: "2026-12-01T06:50:00.000Z",
          sleepStages: { deepMin: 80, remMin: 95, lightMin: 220, awakeMin: 26.5 },
          sleepEfficiency: 91,
          sleepScore: 82,
          readinessScore: 77,
          hrvMs: 54.2,
          restingHeartRate: 52,
          steps: 9123,
          activeCalories: 610,
          totalCalories: 2480,
          sourceUpdatedAt: "2026-12-01T07:00:00.000Z",
        });
        const sparse = row("google_health", "2026-12-01", { steps: 0 });
        await repository.upsertHealthDailyRecords([sparse, full]);

        await expect(repository.listHealthDailyRecords(range)).resolves.toEqual([sparse, full]);
      });

      it("lists by inclusive date range, ordered by date then source, optionally by source", async () => {
        const repository = await factory();
        await repository.upsertHealthDailyRecords([
          row("oura", "2026-12-03", { steps: 3 }),
          row("google_health", "2026-12-01", { steps: 1 }),
          row("oura", "2026-12-01", { steps: 2 }),
          row("oura", "2026-11-30", { steps: 9 }),
          row("oura", "2027-01-01", { steps: 9 }),
        ]);

        const all = await repository.listHealthDailyRecords(range);
        expect(all.map((r) => `${r.date}/${r.source}`)).toEqual([
          "2026-12-01/google_health",
          "2026-12-01/oura",
          "2026-12-03/oura",
        ]);
        const oura = await repository.listHealthDailyRecords({ ...range, source: "oura" });
        expect(oura.map((r) => r.date)).toEqual(["2026-12-01", "2026-12-03"]);
        await expect(
          repository.listHealthDailyRecords({ from: "2026-12-01", to: "2026-12-01" }),
        ).resolves.toHaveLength(2);
      });

      it("upserts idempotently, newer fetchedAt replaces and an older one is ignored", async () => {
        const repository = await factory();
        const first = row("oura", "2026-12-01", { steps: 100 });
        await repository.upsertHealthDailyRecords([first]);
        await repository.upsertHealthDailyRecords([first]);
        await expect(repository.listHealthDailyRecords(range)).resolves.toEqual([first]);

        const newer = row("oura", "2026-12-01", {
          steps: 200,
          fetchedAt: "2026-12-02T09:00:00.000Z",
        });
        await repository.upsertHealthDailyRecords([newer]);
        const older = row("oura", "2026-12-01", {
          steps: 50,
          fetchedAt: "2026-12-02T07:00:00.000Z",
        });
        await repository.upsertHealthDailyRecords([older]);

        const stored = await repository.listHealthDailyRecords(range);
        expect(stored).toEqual([newer]);
      });

      it("replaces the whole row, clearing a metric the provider no longer reports", async () => {
        const repository = await factory();
        await repository.upsertHealthDailyRecords([
          row("oura", "2026-12-01", { steps: 100, hrvMs: 40 }),
        ]);
        await repository.upsertHealthDailyRecords([
          row("oura", "2026-12-01", { steps: 120, fetchedAt: "2026-12-02T09:00:00.000Z" }),
        ]);
        const [stored] = await repository.listHealthDailyRecords(range);
        expect(stored.steps).toBe(120);
        expect(stored.hrvMs).toBeNull();
      });

      it("keeps a RENPHO weight beside the other sources and clears it like any metric", async () => {
        const repository = await factory();
        const weighed = row("renpho", "2026-12-01", { weightKg: 80.45 });
        await repository.upsertHealthDailyRecords([row("oura", "2026-12-01"), weighed]);
        await expect(
          repository.listHealthDailyRecords({ ...range, source: "renpho" }),
        ).resolves.toEqual([weighed]);
        await repository.upsertHealthDailyRecords([
          row("renpho", "2026-12-01", { fetchedAt: "2026-12-02T09:00:00.000Z" }),
        ]);
        const [cleared] = await repository.listHealthDailyRecords({ ...range, source: "renpho" });
        expect(cleared.weightKg).toBeNull();
        const connection = await repository.saveHealthConnection({
          ...(await repository.getHealthConnection("renpho")),
          enabled: true,
          connected: true,
        });
        await expect(repository.getHealthConnection("renpho")).resolves.toEqual(connection);
      });

      it("gives a goal bound to the weight its smoothed value up to the date asked", async () => {
        const repository = await factory();
        await repository.saveAnnualGoal(
          createEmptyAnnualGoal({
            id: "goal-weight",
            title: "Poids",
            sourceId: "health_weight_trend",
          }),
        );
        const current = async (asOfDate: string) =>
          (await repository.computeAnnualGoalSnapshots(2026, asOfDate))[0].currentValue;
        await expect(current("2026-12-31")).resolves.toBeNull();
        await repository.upsertHealthDailyRecords([
          row("renpho", "2026-12-01", { weightKg: 80 }),
          row("renpho", "2026-12-02", { weightKg: 82 }),
          row("renpho", "2026-12-03", { weightKg: 80 }),
        ]);
        await expect(current("2026-12-01")).resolves.toBe(80);
        // The day after the one asked already counts, as on the weight page: 81.01, rounded.
        await expect(current("2026-12-02")).resolves.toBe(81);
        // The newest day is an average too, not its own weight.
        await expect(current("2026-12-31")).resolves.toBe(80.6);
      });

      it("canonicalizes fetchedAt and rejects a whole invalid batch without writing", async () => {
        const repository = await factory();
        await repository.upsertHealthDailyRecords([
          row("oura", "2026-12-01", { fetchedAt: "2026-12-02T09:00:00+01:00" }),
        ]);
        const [stored] = await repository.listHealthDailyRecords(range);
        expect(stored.fetchedAt).toBe("2026-12-02T08:00:00.000Z");

        await expect(
          repository.upsertHealthDailyRecords([
            row("oura", "2026-12-05", { steps: 1 }),
            row("oura", "2026-13-40"),
          ]),
        ).rejects.toThrow(/date/);
        await expect(
          repository.upsertHealthDailyRecords([row("fitbit" as never, "2026-12-06")]),
        ).rejects.toThrow(/source/);
        const after = await repository.listHealthDailyRecords(range);
        expect(after.map((r) => r.date)).toEqual(["2026-12-01"]);
      });

      it("rejects an ambiguous or impossible fetchedAt without overwriting a valid snapshot", async () => {
        const repository = await factory();
        const valid = row("oura", "2026-12-01", { steps: 100, fetchedAt: "2026-03-01T12:00:00Z" });
        await repository.upsertHealthDailyRecords([valid]);
        for (const fetchedAt of ["2026-02-30T12:00:00Z", "2026-12-02T08:00:00"]) {
          await expect(
            repository.upsertHealthDailyRecords([
              row("oura", "2026-12-01", { steps: 999, fetchedAt }),
            ]),
          ).rejects.toThrow(/fetchedAt/);
        }
        const [stored] = await repository.listHealthDailyRecords(range);
        expect(stored.steps).toBe(100);
        expect(stored.fetchedAt).toBe("2026-03-01T12:00:00.000Z");
      });

      it("stores an unusable sleep period as no timing", async () => {
        const repository = await factory();
        await repository.upsertHealthDailyRecords([
          row("google_health", "2026-12-01", {
            sleepMinutes: 400,
            sleepStart: "not-a-timestamp",
            sleepEnd: "2026-12-01T06:30:00Z",
          }),
          row("oura", "2026-12-01", {
            sleepStart: "2026-12-01T06:30:00Z",
            sleepEnd: "2026-11-30T23:00:00Z",
          }),
        ]);
        const stored = await repository.listHealthDailyRecords(range);
        expect(stored.map((r) => [r.sleepStart, r.sleepEnd])).toEqual([
          [null, null],
          [null, null],
        ]);
        expect(stored[0].sleepMinutes).toBe(400);
      });

      it("keeps a submitted batch even when the caller reuses its array before it lands", async () => {
        const repository = await factory();
        const batch = [row("oura", "2026-12-01", { steps: 7 })];
        const pending = repository.upsertHealthDailyRecords(batch);
        batch.length = 0;
        await pending;
        const mutable = [row("oura", "2026-12-02", { steps: 8 })];
        const second = repository.upsertHealthDailyRecords(mutable);
        mutable[0].steps = 9999;
        await second;
        const stored = await repository.listHealthDailyRecords(range);
        expect(stored.map((r) => [r.date, r.steps])).toEqual([
          ["2026-12-01", 7],
          ["2026-12-02", 8],
        ]);
      });

      it("writes nothing from a sparse batch", async () => {
        const repository = await factory();
        const batch = [row("oura", "2026-12-01")];
        batch.length = 2;
        await expect(repository.upsertHealthDailyRecords(batch)).rejects.toThrow(/Missing/);
        await expect(repository.listHealthDailyRecords(range)).resolves.toEqual([]);
      });

      it("deletes only the records of the given source", async () => {
        const repository = await factory();
        await repository.upsertHealthDailyRecords([
          row("oura", "2026-12-01"),
          row("oura", "2026-12-02"),
          row("google_health", "2026-12-01"),
        ]);
        await repository.deleteHealthDailyRecords("oura");
        const left = await repository.listHealthDailyRecords(range);
        expect(left.map((r) => r.source)).toEqual(["google_health"]);
        await repository.deleteHealthDailyRecords("oura");
      });

      it("returns default connections for every source until saved, then persists them", async () => {
        const repository = await factory();
        const initial = await repository.listHealthConnections();
        expect(initial.map((c) => c.source)).toEqual(["oura", "google_health", "renpho"]);
        expect(
          initial.every((c) => !c.enabled && !c.connected && c.lastSyncStatus === "never"),
        ).toBe(true);
        await expect(repository.getHealthConnection("oura")).resolves.toEqual(initial[0]);

        const saved = await repository.saveHealthConnection({
          source: "google_health",
          enabled: true,
          connected: true,
          accountLabel: "me@example.com",
          connectedAt: "2026-12-01T10:00:00.000Z",
          lastSyncAt: "2026-12-02T08:00:00.000Z",
          lastSyncStatus: "error",
          lastError: "token expired",
          needsReconnect: true,
          updatedAt: "2026-12-02T08:00:00.000Z",
        });
        await expect(repository.getHealthConnection("google_health")).resolves.toEqual(saved);
        const [oura, google] = await repository.listHealthConnections();
        expect(oura.connected).toBe(false);
        expect(google).toEqual(saved);
        expect(google.needsReconnect).toBe(true);

        await repository.saveHealthConnection({ ...saved, enabled: false, lastError: null });
        await expect(repository.getHealthConnection("google_health")).resolves.toMatchObject({
          enabled: false,
          lastError: null,
        });
      });

      it("keeps connection state when records are deleted", async () => {
        const repository = await factory();
        await repository.saveHealthConnection({
          ...(await repository.getHealthConnection("oura")),
          connected: true,
          updatedAt: "2026-12-02T08:00:00.000Z",
        });
        await repository.deleteHealthDailyRecords("oura");
        await expect(repository.getHealthConnection("oura")).resolves.toMatchObject({
          connected: true,
        });
      });

      it("returns default merge preferences and persists normalized ones", async () => {
        const repository = await factory();
        await expect(repository.getHealthMergePreferences()).resolves.toEqual(
          defaultHealthMergePreferences(),
        );
        const saved = await repository.saveHealthMergePreferences({
          ...defaultHealthMergePreferences(),
          steps: ["oura", "fitbit" as never, "oura"],
        });
        expect(saved.steps).toEqual(["oura", "google_health"]);
        await expect(repository.getHealthMergePreferences()).resolves.toEqual(saved);
        await expect(repository.getSettings()).resolves.toMatchObject({
          healthMergePreferences: saved,
        });
      });
    });

    describe("health suggestions on daily reads", () => {
      const record = (
        source: HealthSource,
        date: string,
        overrides: Partial<HealthDailyRecord>,
      ): HealthDailyRecord => ({
        source,
        date,
        sleepMinutes: null,
        sleepStart: null,
        sleepEnd: null,
        sleepStages: null,
        sleepEfficiency: null,
        sleepScore: null,
        readinessScore: null,
        hrvMs: null,
        restingHeartRate: null,
        steps: null,
        activeCalories: null,
        totalCalories: null,
        weightKg: null,
        sourceUpdatedAt: null,
        fetchedAt: "2026-04-20T08:00:00.000Z",
        ...overrides,
      });

      it("decorates every daily read without storing the values", async () => {
        const repository = await factory();
        const date = "2026-04-14";
        const entry = createEmptyDailyEntry(date);
        entry.metrics.qualiteSommeil = 55;
        await repository.saveDailyEntry(entry);
        await repository.upsertHealthDailyRecords([
          record("oura", date, { steps: 4000, sleepScore: 82 }),
          record("google_health", date, { steps: 9000, totalCalories: 2900.4 }),
        ]);

        const reads = [
          await repository.getDailyEntry(date),
          (await repository.listDailyEntries(5))[0],
          (await repository.listDailyEntriesOnOrBefore(date, 5))[0],
          (await repository.listDailyEntriesInRange(date, date))[0],
        ];
        for (const read of reads) {
          expect(read?.suggestedMetrics).toMatchObject({
            marche: 9000,
            depenseCalorique: 2900,
            qualiteSommeil: 82,
          });
          expect(read?.healthSuggestions?.marche).toEqual({
            source: "google_health",
            disagreement: true,
          });
          expect(read?.metrics).toMatchObject({ marche: null, qualiteSommeil: 55 });
        }

        await repository.deleteHealthDailyRecords("oura");
        await repository.deleteHealthDailyRecords("google_health");
        const after = await repository.getDailyEntry(date);
        expect(after?.healthSuggestions).toBeUndefined();
        expect(after?.suggestedMetrics?.marche).toBeUndefined();
      });

      it("follows the saved merge preferences", async () => {
        const repository = await factory();
        const date = "2026-04-14";
        await repository.saveDailyEntry(createEmptyDailyEntry(date));
        await repository.upsertHealthDailyRecords([
          record("oura", date, { steps: 4000 }),
          record("google_health", date, { steps: 9000 }),
        ]);
        await repository.saveHealthMergePreferences({
          ...defaultHealthMergePreferences(),
          steps: ["oura", "google_health"],
        });

        const read = await repository.getDailyEntry(date);
        expect(read?.suggestedMetrics?.marche).toBe(4000);
        expect(read?.healthSuggestions?.marche?.source).toBe("oura");
      });

      it("feeds the Sunday-Saturday weekly aggregates, including days with no entry", async () => {
        const repository = await factory();
        // 2026-04-12 is a Sunday: the 11th and the 19th fall outside its week.
        await repository.upsertHealthDailyRecords([
          record("google_health", "2026-04-11", { totalCalories: 9000 }),
          record("google_health", "2026-04-12", { totalCalories: 2100 }),
          record("google_health", "2026-04-18", { totalCalories: 2800 }),
          record("google_health", "2026-04-19", { totalCalories: 9000 }),
        ]);

        const summary = await repository.computeWeeklyReviewSummary("2026-04-12");
        expect(summary.days.map((day) => day.calorieExpenditure)).toEqual([
          2100, 0, 0, 0, 0, 0, 2800,
        ]);
        expect(summary.calorieAverage).toBeCloseTo(4900 / 7);

        const week = await loadDecoratedWeekEntries(repository, "2026-04-12");
        expect(week.map((day) => day.suggestedMetrics?.depenseCalorique ?? null)).toEqual([
          2100,
          null,
          null,
          null,
          null,
          null,
          2800,
        ]);
      });
    });

    describe("core", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it("expires stale suggestions once and keeps the decided ones", async () => {
        const repository = await factory();
        const task = await repository.createTask({ title: "Trier", bucket: "next_action" });
        const createdAt = new Date("2026-03-04T10:00:00").toISOString();
        const message = {
          id: "ai-message:expiry",
          surface: "coach_pulse" as const,
          scopeKey: "2026-03-04",
          stance: "open" as const,
          kind: "pulse",
          inputHash: "expiry",
          promptVersion: "v1",
          model: "vendor/model",
          status: "ok" as const,
          bodyJson: null,
          bodyText: null,
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt,
        };
        const item = (
          id: string,
          type: "intention_draft" | "memory" | "gtd_action",
          payload: Record<string, unknown>,
        ) => ({
          id,
          messageId: message.id,
          type,
          payloadJson: JSON.stringify(payload),
          status: "pending" as const,
          appliedEntityId: null,
          decidedAt: null,
          createdAt,
        });
        await repository.saveCoachPulseEpisode(message, [
          item("p-intention", "intention_draft", { text: "Avancer" }),
          item("p-memory", "memory", { kind: "pattern", statement: "x", confidence: 1 }),
          item("p-task", "gtd_action", { taskId: task.id, action: "defer", reason: "r" }),
          item("p-done", "memory", { kind: "pattern", statement: "y", confidence: 1 }),
        ]);
        await repository.decideAiProposal("p-done", "dismissed");

        await expect(repository.expireStaleAiProposals("2026-03-04")).resolves.toBe(0);
        await repository.completeTask(task.id);
        await expect(repository.expireStaleAiProposals("2026-03-04")).resolves.toBe(1);
        await expect(repository.expireStaleAiProposals("2026-03-05")).resolves.toBe(1);
        await expect(repository.expireStaleAiProposals("2026-03-05")).resolves.toBe(0);

        const statuses = Object.fromEntries(
          (await repository.listAiProposals(message.id)).map((row) => [row.id, row.status]),
        );
        expect(statuses).toEqual({
          "p-intention": "expired",
          "p-memory": "pending",
          "p-task": "expired",
          "p-done": "dismissed",
        });
      });

      it("persists daily entries in memory", async () => {
        const repository = await factory();

        const entry = createEmptyDailyEntry("2026-03-31");
        entry.morningIntention = "Tenir le cap";

        await repository.saveDailyEntry(entry);

        await expect(repository.getDailyEntry("2026-03-31")).resolves.toMatchObject({
          morningIntention: "Tenir le cap",
        });
      });

      it("persists settings", async () => {
        const repository = await factory();
        const settings = defaultAppSettings();
        settings.aiEnabled = true;
        settings.aiApiKey = "secret";

        await repository.saveSettings(settings);

        await expect(repository.getSettings()).resolves.toMatchObject({
          aiEnabled: true,
          aiApiKey: "secret",
        });
      });

      it("round-trips aiMaxTokens of 700 through save and read", async () => {
        const repository = await factory();
        const settings = defaultAppSettings();
        settings.aiMaxTokens = 700;
        settings.aiMaxTokensUpgradeDoneAt = "2026-09-04T12:00:00.000Z";

        await repository.saveSettings(settings);

        await expect(repository.getSettings()).resolves.toMatchObject({ aiMaxTokens: 700 });
      });

      it("imports Google Tasks payload and exposes normalized GTD data", async () => {
        const repository = await factory();

        const summary = await repository.importGoogleTasksExport({
          items: [
            {
              id: "list-1",
              title: "Next Actions - Perso (3)",
              items: [
                {
                  id: "task-1",
                  title: "Appeler maman",
                  status: "needsAction",
                  updated: "2026-03-30T14:00:00.000Z",
                },
                {
                  id: "task-2",
                  title: "Deja fait",
                  status: "completed",
                  updated: "2026-03-29T14:00:00.000Z",
                },
              ],
            },
            {
              id: "list-2",
              title: "Projects - RDC Etudes",
              items: [
                {
                  id: "project-1",
                  title: "Memoire data",
                  status: "needsAction",
                  updated: "2026-03-30T14:00:00.000Z",
                },
              ],
            },
          ],
        });

        const tasks = await repository.listTasks();
        const projects = await repository.listProjects();
        const contexts = await repository.listContexts();

        expect(summary).toMatchObject({
          importedTasks: 1,
          importedProjects: 1,
          skippedCompletedTasks: 1,
        });
        expect(tasks[0]).toMatchObject({
          title: "Appeler maman",
          bucket: "next_action",
        });
        expect(projects[0]).toMatchObject({
          title: "Memoire data",
        });
        expect(contexts.map((context) => context.name)).toEqual(
          expect.arrayContaining(["Perso", "RDC Etudes"]),
        );
      });

      it("creates and renames task contexts dynamically", async () => {
        const repository = await factory();

        const created = await repository.saveContext({
          id: "context:deep-work",
          name: "Deep Work",
          createdAt: "2026-04-01T10:00:00.000Z",
          updatedAt: "2026-04-01T10:00:00.000Z",
        });

        const renamed = await repository.saveContext({
          ...created,
          name: "Travail profond",
        });

        await expect(repository.listContexts()).resolves.toEqual([
          expect.objectContaining({
            id: "context:deep-work",
            name: "Travail profond",
          }),
        ]);

        expect(renamed.name).toBe("Travail profond");
      });

      it("generates one daily relationship task per category and keeps them in next actions", async () => {
        const repository = await factory();

        const settings = await repository.getSettings();
        await repository.saveSettings({
          ...settings,
          relationshipDrawChildrenActivities: ["Lire une histoire ensemble"],
          relationshipDrawSpouseActivities: ["Boire un the ensemble"],
        });

        const generatedCount = await repository.generateDailyRelationshipTasks("2026-04-01");
        const tasks = await repository.listTasks({ includeCompleted: true });

        expect(generatedCount).toBe(2);
        expect(tasks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              title: "Avec enfants : Lire une histoire ensemble",
              bucket: "next_action",
              contextIds: expect.arrayContaining(["context:personnel"]),
              sourceExternalId: "relationship-draw:children:2026-04-01",
            }),
            expect.objectContaining({
              title: "Avec mon épouse : Boire un the ensemble",
              bucket: "next_action",
              contextIds: expect.arrayContaining(["context:personnel"]),
              sourceExternalId: "relationship-draw:spouse:2026-04-01",
            }),
          ]),
        );
      });

      it("does not generate a new relationship task while a previous one stays active", async () => {
        const repository = await factory();

        const settings = await repository.getSettings();
        await repository.saveSettings({
          ...settings,
          relationshipDrawChildrenActivities: ["Lire une histoire ensemble"],
          relationshipDrawSpouseActivities: ["Boire un the ensemble"],
        });

        await repository.generateDailyRelationshipTasks("2026-04-01");
        const firstDayTasks = await repository.listTasks({ includeCompleted: true });
        const spouseTask = firstDayTasks.find(
          (task) => task.sourceExternalId === "relationship-draw:spouse:2026-04-01",
        );
        if (!spouseTask) {
          throw new Error("Tache epouse manquante");
        }

        await repository.completeTask(spouseTask.id, "2026-04-01T21:00:00.000Z");
        const generatedCount = await repository.generateDailyRelationshipTasks("2026-04-02");
        const tasks = await repository.listTasks({ includeCompleted: true });

        expect(generatedCount).toBe(1);
        expect(
          tasks.filter((task) => task.sourceExternalId?.startsWith("relationship-draw:children:")),
        ).toHaveLength(1);
        expect(
          tasks.filter((task) => task.sourceExternalId?.startsWith("relationship-draw:spouse:")),
        ).toHaveLength(2);
      });

      it.each([
        ["2026-10-03", "2026-10-04"],
        ["2026-10-04", "2026-10-03"],
        ["2026-10-04", "2026-10-04"],
      ])(
        "serializes overlapping relationship draws for %s and %s",
        async (firstDate, secondDate) => {
          const repository = await factory();
          await repository.updateSettings((current) => ({
            ...current,
            relationshipDrawsEnabled: true,
            relationshipDrawChildrenActivities: ["Lire ensemble"],
            relationshipDrawSpouseActivities: ["Boire un thé"],
          }));
          const [firstCount, secondCount] = await Promise.all([
            repository.generateDailyRelationshipTasks(firstDate),
            repository.generateDailyRelationshipTasks(secondDate),
            repository.updateSettings((current) => ({ ...current, lastBackupAt: "backup" })),
          ]);
          expect(firstCount + secondCount).toBe(2);
          const tasks = await repository.listTasks({ includeCompleted: true });
          for (const category of ["children", "spouse"]) {
            expect(
              tasks.filter((task) =>
                task.sourceExternalId?.startsWith(`relationship-draw:${category}:`),
              ),
            ).toHaveLength(1);
          }
          expect(await repository.getSettings()).toMatchObject({
            relationshipDrawChildrenProcessedDate: "2026-10-04",
            relationshipDrawSpouseProcessedDate: "2026-10-04",
            lastBackupAt: "backup",
          });
        },
      );

      it("does not move relationship markers backwards or regenerate an older completed day", async () => {
        const repository = await factory();
        await repository.generateDailyRelationshipTasks("2026-10-04");
        const tasks = await repository.listTasks({ includeCompleted: true });
        for (const task of tasks) {
          await repository.completeTask(task.id, "2026-10-04T21:00:00.000Z");
        }
        expect(await repository.generateDailyRelationshipTasks("2026-10-03")).toBe(0);
        expect(await repository.getSettings()).toMatchObject({
          relationshipDrawChildrenProcessedDate: "2026-10-04",
          relationshipDrawSpouseProcessedDate: "2026-10-04",
        });
        expect(await repository.listTasks({ includeCompleted: true })).toHaveLength(tasks.length);
      });

      it("moves reading tasks into the References bucket", async () => {
        const repository = await factory();

        await repository.createTask({
          id: "task-reading",
          title: "Lire un essai",
          bucket: "next_action",
          contextIds: ["context:reading"],
        });

        await repository.createTask({
          id: "task-other",
          title: "Faire un call",
          bucket: "next_action",
          contextIds: ["context:call"],
        });

        const movedCount = await repository.moveTasksWithContextToBucket(
          "context:reading",
          "reference",
        );
        const tasks = await repository.listTasks({ includeCompleted: true });

        expect(movedCount).toBe(1);
        expect(tasks.find((task) => task.id === "task-reading")?.bucket).toBe("reference");
        expect(tasks.find((task) => task.id === "task-other")?.bucket).toBe("next_action");
      });

      it("moves active dated tasks into Scheduled", async () => {
        const repository = await factory();

        await repository.createTask({
          id: "task-date",
          title: "Relire un document",
          bucket: "reference",
          contextIds: ["context:reading"],
          scheduledFor: "2099-04-02T10:00:00.000Z",
        });

        await repository.createTask({
          id: "task-no-date",
          title: "Sans date",
          bucket: "reference",
          contextIds: ["context:reading"],
        });

        const movedCount = await repository.moveTasksWithScheduledDatesToBucket("scheduled");
        const tasks = await repository.listTasks({ includeCompleted: true });

        // `createTaskFromInput` now honors an explicitly requested bucket ("reference") even when
        // `scheduledFor` is also supplied, so the dated task starts out unmoved and this call is
        // what actually moves it into Scheduled.
        expect(movedCount).toBe(1);
        expect(tasks.find((task) => task.id === "task-date")?.bucket).toBe("scheduled");
        expect(tasks.find((task) => task.id === "task-no-date")?.bucket).toBe("reference");
      });

      it("collapses imported recurring tasks and can clear past recurrences", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-03-21T12:00:00.000Z"));

        const repository = await factory();

        await repository.importGoogleTasksExport({
          items: [
            {
              id: "list-1",
              title: "Next Actions - Perso (3)",
              items: [
                {
                  id: "task-old",
                  title: "Retro hebdomadaire",
                  status: "needsAction",
                  task_recurrence_id: "rec-1",
                  scheduled_time: [{ current: true, start: "2026-03-22T10:00:00.000Z" }],
                  updated: "2026-03-22T10:00:00.000Z",
                },
                {
                  id: "task-new",
                  title: "Retro hebdomadaire",
                  status: "needsAction",
                  task_recurrence_id: "rec-1",
                  scheduled_time: [{ current: true, start: "2026-03-29T10:00:00.000Z" }],
                  updated: "2026-03-29T10:00:00.000Z",
                },
              ],
            },
          ],
        });

        await repository.collapseGoogleRecurringTasks({
          items: [
            {
              id: "list-1",
              title: "Next Actions - Perso (3)",
              items: [
                {
                  id: "task-old",
                  title: "Retro hebdomadaire",
                  status: "needsAction",
                  task_recurrence_id: "rec-1",
                  scheduled_time: [{ current: true, start: "2026-03-22T10:00:00.000Z" }],
                  updated: "2026-03-22T10:00:00.000Z",
                },
                {
                  id: "task-new",
                  title: "Retro hebdomadaire",
                  status: "needsAction",
                  task_recurrence_id: "rec-1",
                  scheduled_time: [{ current: true, start: "2026-03-29T10:00:00.000Z" }],
                  updated: "2026-03-29T10:00:00.000Z",
                },
              ],
            },
          ],
        });

        const tasksAfterCollapse = await repository.listTasks({ includeCompleted: true });
        expect(tasksAfterCollapse).toHaveLength(1);
        expect(tasksAfterCollapse[0]).toMatchObject({
          recurrenceGroupId: "rec-1",
          pendingPastRecurrences: 1,
          plannedOrder: null,
          scheduledFor: "2026-03-29T10:00:00.000Z",
        });

        await repository.clearPastRecurrences("google-recurrence:rec-1");
        const tasksAfterClear = await repository.listTasks({ includeCompleted: true });
        expect(tasksAfterClear[0].pendingPastRecurrences).toBe(0);
      });

      it("computes daily task stats from GTD events", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));

        const repository = await factory();
        const today = "2026-04-08";
        const yesterday = addDays(today, -1);

        await repository.createTask({
          id: "task-start",
          title: "Action deja la",
          bucket: "next_action",
          createdAt: `${yesterday}T08:00:00`,
        });

        await repository.createTask({
          id: "task-move",
          title: "Inbox a clarifier",
          bucket: "inbox",
          createdAt: `${yesterday}T08:00:00`,
        });

        await repository.moveTask("task-move", "next_action", []);

        await repository.createTask({
          id: "task-scheduled",
          title: "Call planifie",
          bucket: "scheduled",
          scheduledFor: `${addDays(today, 1)}T15:30:00`,
          createdAt: `${today}T09:00:00`,
        });

        await repository.completeTask("task-start", `${today}T18:00:00`);

        await expect(repository.computeDailyTaskStats(today)).resolves.toMatchObject({
          tasksAtStart: 1,
          tasksAdded: 1,
          tasksCompleted: 1,
          tasksRemaining: 1,
        });

        await expect(repository.getDailyTaskBreakdown(today)).resolves.toEqual(
          expect.objectContaining({
            addedTasks: [expect.objectContaining({ id: "task-move" })],
            completedTasks: [expect.objectContaining({ id: "task-start" })],
          }),
        );

        await repository.completeTask("task-scheduled", `${today}T19:00:00`);

        await expect(repository.computeDailyTaskStats(today)).resolves.toMatchObject({
          tasksAtStart: 1,
          tasksAdded: 2,
          tasksCompleted: 2,
          tasksRemaining: 1,
        });

        await expect(repository.getDailyTaskBreakdown(today)).resolves.toEqual(
          expect.objectContaining({
            addedTasks: expect.arrayContaining([
              expect.objectContaining({ id: "task-move" }),
              expect.objectContaining({ id: "task-scheduled" }),
            ]),
            completedTasks: expect.arrayContaining([
              expect.objectContaining({ id: "task-start" }),
              expect.objectContaining({ id: "task-scheduled" }),
            ]),
          }),
        );
      });

      it("counts a due Scheduled task as added after auto-promotion into Next Actions", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));

        const repository = await factory();
        const today = "2026-04-08";

        await repository.createTask({
          id: "task-due-scheduled",
          title: "Call due today",
          bucket: "scheduled",
          scheduledFor: `${today}T09:00:00`,
          createdAt: `${addDays(today, -2)}T08:00:00`,
        });

        // Stats are pure reads: before reconciliation the task is still Scheduled and not "added".
        await expect(repository.computeDailyTaskStats(today)).resolves.toMatchObject({
          tasksAdded: 0,
        });
        expect(await repository.listTaskEvents({ types: ["task_moved_to_next_action"] })).toEqual(
          [],
        );

        await repository.reconcileDay(today);

        await expect(repository.computeDailyTaskStats(today)).resolves.toMatchObject({
          tasksAdded: 1,
          tasksCompleted: 0,
        });

        await expect(repository.getDailyTaskBreakdown(today)).resolves.toEqual(
          expect.objectContaining({
            addedTasks: [
              expect.objectContaining({ id: "task-due-scheduled", bucket: "next_action" }),
            ],
          }),
        );

        const events = await repository.listTaskEvents({ types: ["task_moved_to_next_action"] });
        expect(events).toEqual([
          expect.objectContaining({
            taskId: "task-due-scheduled",
            type: "task_moved_to_next_action",
          }),
        ]);
      });

      it("tracks project status duration from the last status change", async () => {
        const repository = await factory();

        const createdProject = await repository.saveProject({
          id: "project-1",
          title: "Projet test",
          status: "active",
          statusChangedAt: "2026-03-01T10:00:00.000Z",
          notes: "",
          contextIds: [],
          source: "manual",
          sourceExternalId: null,
          createdAt: "2026-03-01T10:00:00.000Z",
          updatedAt: "2026-03-01T10:00:00.000Z",
        });

        const afterNotesEdit = await repository.saveProject({
          ...createdProject,
          notes: "Note modifiee",
        });

        expect(afterNotesEdit.statusChangedAt).toBe(createdProject.statusChangedAt);

        const afterStatusChange = await repository.saveProject({
          ...afterNotesEdit,
          status: "on_hold",
        });

        expect(afterStatusChange.statusChangedAt).not.toBe(createdProject.statusChangedAt);
      });

      it("persists pomodoro sessions, free-form titles, task switches and daily stats", async () => {
        const repository = await factory();

        await repository.createTask({
          id: "task-focus",
          title: "Rediger le plan",
          bucket: "next_action",
        });

        const startedState = await repository.startPomodoro({
          taskId: "task-focus",
        });

        expect(startedState.activeSession).toMatchObject({
          kind: "focus",
          activeTaskId: "task-focus",
        });

        const activeSession = startedState.activeSession;
        if (!activeSession) {
          throw new Error("Session Pomodoro manquante");
        }

        const sessionId = activeSession.id;
        const startedAtMs = new Date(activeSession.startedAt).getTime();
        const switchAt = new Date(startedAtMs + 10 * 60 * 1000).toISOString();
        const completeAt = new Date(startedAtMs + 25 * 60 * 1000).toISOString();

        await repository.switchPomodoroTask(sessionId, null, "Inbox zero", switchAt);
        await repository.stopPomodoroSession(sessionId, "completed", completeAt);

        const today = getTodayDate();
        const summaries = await repository.listPomodoroTaskSummaries(today, completeAt);
        const stats = await repository.computeDailyPomodoroStats(today);

        expect(summaries).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              taskId: "task-focus",
              sessionCount: 1,
            }),
            expect.objectContaining({
              taskId: null,
              taskTitle: "Inbox zero",
              sessionCount: 1,
            }),
          ]),
        );
        expect(stats.completedFocusSessions).toBe(1);
      });

      it("pauses and resumes a pomodoro session while preserving remaining time and task context", async () => {
        const repository = await factory();

        await repository.createTask({
          id: "task-focus",
          title: "Rediger le plan",
          bucket: "next_action",
        });

        const startedState = await repository.startPomodoro({
          taskId: "task-focus",
        });
        const activeSession = startedState.activeSession;
        if (!activeSession) {
          throw new Error("Session Pomodoro manquante");
        }

        const pauseAt = new Date(
          new Date(activeSession.startedAt).getTime() + 5 * 60 * 1000,
        ).toISOString();
        await repository.pausePomodoroSession(activeSession.id, pauseAt);

        const pausedState = await repository.getPomodoroState();
        expect(pausedState.activeSession?.status).toBe("paused");
        expect(pausedState.activeSession?.pausedRemainingMs).toBe(20 * 60 * 1000);
        expect(pausedState.activeSession?.activeTaskId).toBe("task-focus");

        const resumeAt = new Date(new Date(pauseAt).getTime() + 12 * 60 * 1000).toISOString();
        await repository.resumePomodoroSession(activeSession.id, resumeAt);

        const resumedState = await repository.getPomodoroState();
        expect(resumedState.activeSession?.status).toBe("running");
        expect(resumedState.activeSession?.activeTaskId).toBe("task-focus");
        expect(resumedState.activeSession?.endsAt).toBe(
          new Date(new Date(resumeAt).getTime() + 20 * 60 * 1000).toISOString(),
        );
      });

      it("retargets a paused pomodoro to another task without changing remaining time", async () => {
        const repository = await factory();

        await repository.createTask({
          id: "task-focus",
          title: "Rediger le plan",
          bucket: "next_action",
        });
        await repository.createTask({
          id: "task-other",
          title: "Autre focus",
          bucket: "next_action",
        });

        const startedState = await repository.startPomodoro({
          taskId: "task-focus",
        });
        const activeSession = startedState.activeSession;
        if (!activeSession) {
          throw new Error("Session Pomodoro manquante");
        }

        const pauseAt = new Date(
          new Date(activeSession.startedAt).getTime() + 5 * 60 * 1000,
        ).toISOString();
        await repository.pausePomodoroSession(activeSession.id, pauseAt);

        const switchAt = new Date(new Date(pauseAt).getTime() + 60 * 1000).toISOString();
        const retargeted = await repository.switchPomodoroTask(
          activeSession.id,
          "task-other",
          null,
          switchAt,
        );
        expect(retargeted.activeSession?.status).toBe("paused");
        expect(retargeted.activeSession?.pausedRemainingMs).toBe(20 * 60 * 1000);
        expect(retargeted.activeSession?.activeTaskId).toBe("task-other");

        const resumeAt = new Date(new Date(switchAt).getTime() + 5 * 60 * 1000).toISOString();
        const resumed = await repository.resumePomodoroSession(activeSession.id, resumeAt);
        expect(resumed.activeSession?.status).toBe("running");
        expect(resumed.activeSession?.activeTaskId).toBe("task-other");
        expect(resumed.activeSession?.pausedRemainingMs).toBeNull();
        expect(resumed.activeSession?.endsAt).toBe(
          new Date(new Date(resumeAt).getTime() + 20 * 60 * 1000).toISOString(),
        );
      });

      it("generates recurring tasks once per due day and exposes previews", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-01T12:00:00.000Z"));

        const repository = await factory();

        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:weekly-review",
          title: "Weekly review",
          notes: "",
          targetBucket: "next_action",
          contextIds: [],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [0],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 6,
          scheduledTime: null,
          startDate: "2026-04-01",
          status: "active",
          lastGeneratedForDate: null,
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-04-01T00:00:00.000Z",
          createdAt: "2026-04-01T00:00:00.000Z",
          updatedAt: "2026-04-01T00:00:00.000Z",
        });

        await repository.generateDueRecurringTasks("2026-04-01");
        await repository.generateDueRecurringTasks("2026-04-01");

        const tasks = await repository.listTasks({ includeCompleted: true });
        const previews = await repository.listRecurringPreviewOccurrences(
          "2026-04-01",
          "2026-04-04",
        );

        expect(
          tasks.filter((task) => task.recurringTemplateId === "recurring-template:weekly-review"),
        ).toHaveLength(1);
        expect(tasks[0]).toMatchObject({
          isRecurringInstance: true,
          recurrenceDueDate: "2026-04-01",
        });
        expect(previews.map((preview) => preview.dueDate)).toEqual([
          "2026-04-02",
          "2026-04-03",
          "2026-04-04",
        ]);
      });

      it("increments missed recurring occurrences and lets a task edit apply to the whole series", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-05-02T12:00:00.000Z"));

        const repository = await factory();

        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:monthly-plan",
          title: "Planification mensuelle",
          notes: "",
          targetBucket: "scheduled",
          contextIds: [],
          projectId: null,
          ruleType: "monthly",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [6],
          monthlyMode: "nth_weekday",
          dayOfMonth: null,
          nthWeek: 1,
          weekday: 6,
          scheduledTime: "09:00",
          startDate: "2026-04-01",
          status: "active",
          lastGeneratedForDate: null,
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-04-01T00:00:00.000Z",
          createdAt: "2026-04-01T00:00:00.000Z",
          updatedAt: "2026-04-01T00:00:00.000Z",
        });

        await repository.generateDueRecurringTasks("2026-04-04");
        await repository.generateDueRecurringTasks("2026-05-02");

        let tasks = await repository.listTasks({ includeCompleted: true });
        expect(tasks[0]).toMatchObject({
          recurrenceDueDate: "2026-05-02",
          pendingPastRecurrences: 1,
          plannedOrder: null,
        });

        await repository.applyRecurringEditScope(tasks[0].id, "series", {
          title: "Planification mensuelle revue",
        });

        const templates = await repository.listRecurringTaskTemplates();
        tasks = await repository.listTasks({ includeCompleted: true });

        expect(templates[0].title).toBe("Planification mensuelle revue");
        expect(tasks[0].title).toBe("Planification mensuelle revue");
      });

      it("does not fast-forward a daily recurrence when a weekly summary includes future days", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-09-07T15:00:00.000Z"));

        const repository = await factory();
        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:matin",
          title: "Routine du matin",
          notes: "",
          targetBucket: "next_action",
          contextIds: [],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [1],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 1,
          scheduledTime: null,
          startDate: "2026-09-07",
          status: "active",
          lastGeneratedForDate: null,
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-09-07T00:00:00.000Z",
          createdAt: "2026-09-07T00:00:00.000Z",
          updatedAt: "2026-09-07T00:00:00.000Z",
        });

        // Reads never generate: a summary that spans future days leaves the watermark untouched.
        await repository.computeWeeklyReviewSummary("2026-09-27");
        expect((await repository.listRecurringTaskTemplates())[0]?.lastGeneratedForDate).toBeNull();
        expect(await repository.listTasks({ includeCompleted: true })).toHaveLength(0);

        await repository.reconcileDay("2026-09-07");

        const templates = await repository.listRecurringTaskTemplates();
        expect(templates[0]?.lastGeneratedForDate).toBe("2026-09-07");
        let tasks = await repository.listTasks({ includeCompleted: true });
        expect(tasks[0]).toMatchObject({
          status: "active",
          bucket: "next_action",
          recurrenceDueDate: "2026-09-07",
        });

        await repository.completeTask(tasks[0].id, "2026-09-07T20:00:00.000Z");
        vi.setSystemTime(new Date("2026-09-08T15:00:00.000Z"));
        await repository.generateDueRecurringTasks("2026-09-08");

        tasks = await repository.listTasks({ includeCompleted: true });
        expect(tasks.find((task) => task.status === "active")).toMatchObject({
          bucket: "next_action",
          recurrenceDueDate: "2026-09-08",
        });
      });

      it("resumes a daily recurrence whose watermark was already advanced past today", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-09-25T15:00:00.000Z"));

        const repository = await factory();
        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:matin",
          title: "Routine du matin",
          notes: "",
          targetBucket: "next_action",
          contextIds: [],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [1],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 1,
          scheduledTime: null,
          startDate: "2026-04-03",
          status: "active",
          lastGeneratedForDate: "2026-10-03",
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-09-08T16:24:52.601Z",
          createdAt: "2026-04-03T00:00:00.000Z",
          updatedAt: "2026-09-08T16:24:52.601Z",
        });
        await repository.saveTask({
          id: "recurring-task:recurring-template:matin",
          title: "Routine du matin",
          notes: "",
          status: "completed",
          bucket: "next_action",
          contextIds: [],
          projectId: null,
          parentTaskId: null,
          scheduledFor: null,
          deadline: null,
          recurringTemplateId: "recurring-template:matin",
          recurrenceDueDate: "2026-10-03",
          isRecurringInstance: true,
          completedAt: "2026-09-08T16:24:52.561Z",
          recurrenceGroupId: null,
          pendingPastRecurrences: 0,
          plannedOrder: null,
          source: "manual",
          sourceExternalId: null,
          sourceUrl: null,
          createdAt: "2026-09-07T15:51:22.605Z",
          updatedAt: "2026-09-08T16:24:52.586Z",
        });

        await repository.generateDueRecurringTasks("2026-09-25");

        const tasks = await repository.listTasks({ includeCompleted: true });
        expect(tasks.find((task) => task.status === "active")).toMatchObject({
          bucket: "next_action",
          recurrenceDueDate: "2026-09-25",
          pendingPastRecurrences: 16,
        });
        const templates = await repository.listRecurringTaskTemplates();
        expect(templates[0]?.lastGeneratedForDate).toBe("2026-09-25");
      });

      it("rewinds an active future instance, reduces pending counters, and emits lifecycle events", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-09-08T15:00:00.000Z"));

        const repository = await factory();
        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:matin",
          title: "Routine du matin",
          notes: "",
          targetBucket: "next_action",
          contextIds: [],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [1],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 1,
          scheduledTime: null,
          startDate: "2026-08-01",
          status: "active",
          lastGeneratedForDate: "2026-09-27",
          pendingMissedOccurrences: 26,
          statusChangedAt: "2026-08-01T00:00:00.000Z",
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-09-27T00:00:00.000Z",
        });
        await repository.saveTask({
          id: "recurring-task:recurring-template:matin",
          title: "Routine du matin",
          notes: "",
          status: "active",
          bucket: "next_action",
          contextIds: [],
          projectId: null,
          parentTaskId: null,
          scheduledFor: null,
          deadline: null,
          recurringTemplateId: "recurring-template:matin",
          recurrenceDueDate: "2026-09-27",
          isRecurringInstance: true,
          completedAt: null,
          recurrenceGroupId: null,
          pendingPastRecurrences: 26,
          plannedOrder: null,
          source: "manual",
          sourceExternalId: null,
          sourceUrl: null,
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-09-27T00:00:00.000Z",
        });

        await repository.generateDueRecurringTasks("2026-09-08");

        const tasks = await repository.listTasks({ includeCompleted: true });
        const active = tasks.find((task) => task.status === "active");
        expect(active).toMatchObject({
          recurrenceDueDate: "2026-09-08",
          pendingPastRecurrences: 7,
        });
        const templates = await repository.listRecurringTaskTemplates();
        expect(templates[0]).toMatchObject({
          lastGeneratedForDate: "2026-09-08",
          pendingMissedOccurrences: 7,
        });
        const events = await repository.listTaskEvents();
        expect(
          events.some(
            (event) =>
              event.taskId === active?.id &&
              event.type === "task_moved_to_next_action" &&
              event.eventDate === "2026-09-08",
          ),
        ).toBe(true);
        await expect(repository.computeDailyTaskStats("2026-09-08")).resolves.toMatchObject({
          tasksAdded: 1,
        });
      });

      it("cancels a prematurely generated instance before the template start date", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-09-07T15:00:00.000Z"));

        const repository = await factory();
        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:future",
          title: "Future start",
          notes: "",
          targetBucket: "next_action",
          contextIds: [],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [1],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 1,
          scheduledTime: null,
          startDate: "2026-09-11",
          status: "active",
          lastGeneratedForDate: "2026-09-11",
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-09-07T00:00:00.000Z",
          createdAt: "2026-09-07T00:00:00.000Z",
          updatedAt: "2026-09-07T00:00:00.000Z",
        });
        await repository.saveTask({
          id: "recurring-task:recurring-template:future",
          title: "Future start",
          notes: "",
          status: "active",
          bucket: "next_action",
          contextIds: [],
          projectId: null,
          parentTaskId: null,
          scheduledFor: null,
          deadline: null,
          recurringTemplateId: "recurring-template:future",
          recurrenceDueDate: "2026-09-11",
          isRecurringInstance: true,
          completedAt: null,
          recurrenceGroupId: null,
          pendingPastRecurrences: 0,
          plannedOrder: null,
          source: "manual",
          sourceExternalId: null,
          sourceUrl: null,
          createdAt: "2026-09-07T00:00:00.000Z",
          updatedAt: "2026-09-07T00:00:00.000Z",
        });

        await repository.generateDueRecurringTasks("2026-09-07");

        const tasks = await repository.listTasks({ includeCompleted: true });
        expect(tasks.find((task) => task.status === "active")).toBeUndefined();
        expect(tasks[0]).toMatchObject({ status: "cancelled" });
        const templates = await repository.listRecurringTaskTemplates();
        expect(templates[0]?.lastGeneratedForDate).toBeNull();
      });

      it("persists weekly reviews and computes weekly summaries from daily entries", async () => {
        const repository = await factory();

        const weekDates = [
          "2026-03-29",
          "2026-03-30",
          "2026-03-31",
          "2026-04-01",
          "2026-04-02",
          "2026-04-03",
          "2026-04-04",
        ];

        for (const date of weekDates) {
          const entry = createEmptyDailyEntry(date);
          entry.metrics.qualiteSommeil = 80;
          entry.metrics.tempsEcranTelephone = 90;
          entry.metrics.pomodoris = 5;
          entry.metrics.tachesAjoutes = 4;
          entry.metrics.tachesRealises = 3;
          entry.principleChecks.priereDuMatin = true;
          entry.principleChecks.respectTrc = true;
          await repository.saveDailyEntry(entry);
        }

        await repository.saveWeeklyReview({
          weekStartDate: "2026-03-29",
          weekEndDate: "2026-04-04",
          status: "closed",
          notes: {
            bilan: "Bonne semaine",
            budget: "",
            tempsEtPlan: "",
            collecte: "",
            calendrier: "",
            gtd: "",
            alignement: "",
            dimanche: "",
          },
          ritualChecklist: {
            bilan: true,
            budget: false,
            tempsEtPlan: false,
            collecte: false,
            calendrier: false,
            gtd: false,
            alignement: false,
            dimanche: true,
          },
          updatedAt: "2026-04-04T18:00:00.000Z",
        });

        await expect(repository.getWeeklyReview("2026-03-29")).resolves.toMatchObject({
          status: "closed",
          notes: expect.objectContaining({
            bilan: "Bonne semaine",
          }),
          ritualChecklist: expect.objectContaining({
            dimanche: true,
          }),
        });

        await expect(repository.computeWeeklyReviewSummary("2026-03-29")).resolves.toMatchObject({
          sleepAverage: 80,
          trcDaysRespected: 7,
          screenTimeTotalMinutes: 630,
          pomodorisTotal: 35,
          tasksAddedTotal: 28,
          tasksCompletedTotal: 21,
        });
      });

      it("persists monthly reviews and annual goals with linked snapshots", async () => {
        const repository = await factory();

        for (const date of ["2026-04-01", "2026-04-02", "2026-04-03"]) {
          const entry = createEmptyDailyEntry(date);
          entry.metrics.qualiteSommeil = 81;
          entry.metrics.tempsEcranTelephone = 90;
          entry.metrics.pomodoris = 5;
          entry.metrics.tachesAjoutes = 4;
          entry.metrics.tachesRealises = 3;
          entry.principleChecks.priereDuMatin = true;
          entry.principleChecks.respectTrc = true;
          await repository.saveDailyEntry(entry);
        }

        await repository.saveMonthlyReview({
          monthKey: "2026-04",
          monthStartDate: "2026-04-01",
          monthEndDate: "2026-04-30",
          status: "draft",
          notes: {
            bilan: "Cap clair",
            journaux: "",
            finances: "",
            temps: "",
            progressionObjectifs: "",
            missionObjectifs: "",
            nettoyageListes: "",
            calendrier: "",
            grosProjets: "",
            developpement: "",
          },
          ritualChecklist: {
            bilan: true,
            journaux: false,
            finances: false,
            temps: false,
            progressionObjectifs: false,
            missionObjectifs: false,
            nettoyageListes: false,
            calendrier: false,
            grosProjets: false,
            developpement: false,
          },
          updatedAt: "2026-05-02T18:00:00.000Z",
        });

        await repository.saveAnnualGoal({
          id: "",
          title: "Sommeil annuel",
          dimension: "physique",
          description: "",
          targetValue: 80,
          unit: "/100",
          sourceId: "weekly_sleep_average",
          manualCurrentValue: null,
          evaluations: {
            "2026-04": {
              monthKey: "2026-04",
              score: 75,
              trend: "up",
              notes: "Bon rythme",
              blockers: "",
            },
          },
          measurementType: "numeric",
          status: "active",
          deadline: null,
          startingValue: null,
          direction: null,
          cadenceTarget: null,
          cadencePeriod: "week",
          principleKey: null,
          progressLog: {},
          milestones: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        await expect(repository.getMonthlyReview("2026-04")).resolves.toMatchObject({
          notes: expect.objectContaining({
            bilan: "Cap clair",
          }),
        });

        await expect(repository.computeMonthlyReviewSummary("2026-04")).resolves.toMatchObject({
          daysTracked: 3,
          sleepAverage: 81,
          pomodorisTotal: 15,
        });

        await expect(repository.computeAnnualGoalSnapshots(2026)).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              goal: expect.objectContaining({
                title: "Sommeil annuel",
              }),
              sourceLabel: "Sommeil moyen hebdo",
            }),
          ]),
        );
      });

      it("round-trips progressLog and milestones on an annual goal", async () => {
        const repository = await factory();

        await repository.saveAnnualGoal({
          id: "goal-cumulative",
          title: "Lire 24 livres",
          dimension: "intellectuelle",
          description: "",
          targetValue: 24,
          unit: "livres",
          sourceId: null,
          manualCurrentValue: null,
          evaluations: {},
          measurementType: "cumulative",
          status: "active",
          deadline: null,
          startingValue: null,
          direction: null,
          cadenceTarget: null,
          cadencePeriod: "week",
          principleKey: null,
          progressLog: { "2026-01": 2, "2026-02": 3 },
          milestones: [
            { id: "milestone-1", title: "10 livres", completedAt: "2026-02-01", sortOrder: 0 },
            { id: "milestone-2", title: "24 livres", completedAt: null, sortOrder: 1 },
          ],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        const goals = await repository.listAnnualGoals();
        expect(goals[0].progressLog).toEqual({ "2026-01": 2, "2026-02": 3 });
        expect(goals[0].milestones).toEqual([
          { id: "milestone-1", title: "10 livres", completedAt: "2026-02-01", sortOrder: 0 },
          { id: "milestone-2", title: "24 livres", completedAt: null, sortOrder: 1 },
        ]);
      });

      it("persists weekly objectives and per-week manual results", async () => {
        const repository = await factory();

        const saved = await repository.saveWeeklyObjective({
          id: "",
          title: "Software Development",
          kind: "time",
          targetHours: 2,
          rescuetimeKind: "category",
          rescuetimeThing: "Software Development",
          sortOrder: 0,
          startsOnWeekStartDate: "2026-08-09",
          endsOnWeekStartDate: null,
          createdAt: "",
          updatedAt: "",
        });

        await repository.saveWeeklyObjectiveResult({
          weekStartDate: "2026-08-03",
          objectiveId: saved.id,
          achieved: false,
          updatedAt: "",
        });

        await expect(repository.listWeeklyObjectives()).resolves.toEqual([
          expect.objectContaining({
            id: saved.id,
            title: "Software Development",
            startsOnWeekStartDate: "2026-08-09",
          }),
        ]);

        await expect(repository.getWeeklyObjectiveResults("2026-08-03")).resolves.toEqual([
          expect.objectContaining({
            objectiveId: saved.id,
            achieved: false,
          }),
        ]);

        const manual = await repository.saveWeeklyObjective({
          id: "",
          title: "Budget review",
          kind: "manual",
          targetHours: null,
          rescuetimeKind: null,
          rescuetimeThing: null,
          sortOrder: 1,
          startsOnWeekStartDate: "2026-08-02",
          endsOnWeekStartDate: null,
          createdAt: "",
          updatedAt: "",
        });
        await repository.saveWeeklyObjectiveResult({
          weekStartDate: "2026-08-16",
          objectiveId: manual.id,
          achieved: true,
          updatedAt: "",
        });
        const afterDone = await repository.listWeeklyObjectives();
        expect(afterDone).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: saved.id, endsOnWeekStartDate: null }),
            expect.objectContaining({ id: manual.id, endsOnWeekStartDate: "2026-08-09" }),
          ]),
        );
        await repository.saveWeeklyObjectiveResult({
          weekStartDate: "2026-08-23",
          objectiveId: manual.id,
          achieved: true,
          updatedAt: "",
        });
        const afterStaleLaterWeek = await repository.listWeeklyObjectives();
        expect(afterStaleLaterWeek).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: manual.id, endsOnWeekStartDate: "2026-08-09" }),
          ]),
        );
        await repository.deleteWeeklyObjective(saved.id);
        await repository.deleteWeeklyObjective(manual.id);
        await expect(repository.listWeeklyObjectives()).resolves.toEqual([]);
        await expect(repository.getWeeklyObjectiveResults("2026-08-03")).resolves.toEqual([]);
      });

      it("persists two review_section_draft proposals atomically in one episode", async () => {
        const repository = await factory();
        const message = {
          id: "ai-message:episode",
          surface: "weekly_synthesis" as const,
          scopeKey: "2026-08-02",
          stance: null,
          kind: "weekly",
          inputHash: "hash",
          promptVersion: "weekly_synthesis.v1",
          model: "local",
          status: "skipped" as const,
          bodyJson: "{}",
          bodyText: "Local",
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt: "2026-08-29T08:00:00.000Z",
        };

        const saved = await repository.saveCoachPulseEpisode(message, [
          {
            id: "ai-proposal:draft-1",
            messageId: message.id,
            type: "review_section_draft",
            payloadJson: JSON.stringify({ sectionKey: "tempsEtPlan", text: "Plan" }),
            status: "pending",
            appliedEntityId: null,
            decidedAt: null,
            createdAt: "2026-08-29T08:00:00.000Z",
          },
          {
            id: "ai-proposal:draft-2",
            messageId: message.id,
            type: "review_section_draft",
            payloadJson: JSON.stringify({ sectionKey: "dimanche", text: "Dimanche" }),
            status: "pending",
            appliedEntityId: null,
            decidedAt: null,
            createdAt: "2026-08-29T08:00:00.000Z",
          },
        ]);

        expect(saved.proposals).toHaveLength(2);
        expect(saved.proposals.every((proposal) => proposal.type === "review_section_draft")).toBe(
          true,
        );
      });

      it("round-trips a pastor_verse message and keeps it out of listAiMessagesForDate", async () => {
        const repository = await factory();
        const message = {
          id: "ai-message:pastor",
          surface: "pastor_verse" as const,
          scopeKey: "pastor:2026-08-29",
          stance: null,
          kind: "daily",
          inputHash: "hash",
          promptVersion: "pastor_verse.v1",
          model: "local",
          status: "ok" as const,
          bodyJson: JSON.stringify({
            pick: "list",
            verseId: "php-4-6-7",
            reference: { book: "PHP", chapter: 4, verseStart: 6, verseEnd: 7 },
            principleKey: null,
            intent: "reinforcement",
            title: "Philippiens 4, 6-7",
            explanation: "Texte",
            practice: null,
          }),
          bodyText: "Philippiens 4, 6-7 — Titre",
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt: "2026-08-29T08:00:00.000Z",
        };

        const saved = await repository.saveCoachPulseEpisode(message, []);
        expect(saved.message.surface).toBe("pastor_verse");

        const latest = await repository.getLatestAiMessage(
          "pastor_verse",
          "pastor:2026-08-29",
          "ok",
        );
        expect(latest?.id).toBe("ai-message:pastor");

        // Regression: `listAiMessagesForDate` matches `scope_key = date OR LIKE 'date#%'`. A
        // `pastor:YYYY-MM-DD` scope key must never match, so the coach pulse engine never treats a
        // pastor row as one of its own slots for the day.
        const forDate = await repository.listAiMessagesForDate("2026-08-29");
        expect(forDate.find((item) => item.surface === "pastor_verse")).toBeUndefined();
      });

      describe("addPastorCustomVerse", () => {
        const candidate: CatalogVerse = {
          id: "custom-job-42-10",
          reference: { book: "JOB", chapter: 42, verseStart: 10, verseEnd: 10 },
          principleKeys: ["managedSolitude"],
          credoKeys: ["procheDeDieu"],
          note: "Apres l'epreuve, une restauration est possible.",
        };

        it("appends a new reference and returns added: true with the merged settings", async () => {
          const repository = await factory();
          await repository.initialize();

          const result = await repository.addPastorCustomVerse(candidate);

          expect(result.added).toBe(true);
          expect(result.settings.aiPastorCustomVerses).toEqual([candidate]);
          // The write is durable, not just returned — a fresh read sees the same merged settings.
          await expect(repository.getSettings()).resolves.toMatchObject({
            aiPastorCustomVerses: [candidate],
          });
        });

        it("is a no-op (added: false, settings unchanged) when the reference is already a custom verse", async () => {
          const repository = await factory();
          await repository.initialize();
          await repository.addPastorCustomVerse(candidate);

          const result = await repository.addPastorCustomVerse(candidate);

          expect(result.added).toBe(false);
          expect(result.settings.aiPastorCustomVerses).toEqual([candidate]);
          const settings = await repository.getSettings();
          expect(settings.aiPastorCustomVerses).toEqual([candidate]);
        });

        it("is a no-op (added: false, settings unchanged) when the reference already exists in the checked-in catalog", async () => {
          const repository = await factory();
          await repository.initialize();
          const checkedIn = loadVerseCatalog()[0];
          const duplicate: CatalogVerse = {
            id: "custom-duplicate",
            reference: checkedIn.reference,
            principleKeys: ["managedSolitude"],
            credoKeys: ["procheDeDieu"],
            note: "Une note differente pour la meme reference.",
          };

          const result = await repository.addPastorCustomVerse(duplicate);

          expect(result.added).toBe(false);
          expect(result.settings.aiPastorCustomVerses).toEqual([]);
          const settings = await repository.getSettings();
          expect(settings.aiPastorCustomVerses).toEqual([]);
        });

        it("preserves an unrelated settings field written between the caller's snapshot and the call", async () => {
          const repository = await factory();
          await repository.initialize();

          // Simulates the exact race this method exists to close: some other feature (pulse/backup)
          // reads settings, then — before it saves — this call reads-and-writes settings with a
          // freshly appended custom verse. The other feature's later `saveSettings` (built from its
          // now-stale snapshot) is a separate, still-open race (see docs/ai-settings-and-privacy.md's
          // "Settings save concurrency"); what `addPastorCustomVerse` itself must guarantee is that
          // its own write reflects the latest committed state, not a snapshot taken before some
          // other write already landed.
          const staleSnapshot = await repository.getSettings();
          await repository.saveSettings({
            ...staleSnapshot,
            lastBackupAt: "2026-09-13T08:00:00.000Z",
          });

          const result = await repository.addPastorCustomVerse(candidate);

          expect(result.settings.lastBackupAt).toBe("2026-09-13T08:00:00.000Z");
          expect(result.settings.aiPastorCustomVerses).toEqual([candidate]);
          const settings = await repository.getSettings();
          expect(settings.lastBackupAt).toBe("2026-09-13T08:00:00.000Z");
          expect(settings.aiPastorCustomVerses).toEqual([candidate]);
        });
      });

      it("getLatestAiMessage returns the newest matching scope even when many other rows exist", async () => {
        const repository = await factory();

        for (let index = 0; index < 25; index += 1) {
          await repository.saveAiMessage({
            id: `ai-message:other-${index}`,
            surface: "weekly_synthesis",
            scopeKey: "2026-07-05",
            stance: null,
            kind: "weekly",
            inputHash: `hash-other-${index}`,
            promptVersion: "weekly_synthesis.v1",
            model: "local",
            status: "ok",
            bodyJson: "{}",
            bodyText: "Other",
            deltaClass: null,
            notified: false,
            tokensPrompt: null,
            tokensCompletion: null,
            latencyMs: null,
            createdAt: `2026-08-29T09:00:${String(index).padStart(2, "0")}.000Z`,
          });
        }

        await repository.saveAiMessage({
          id: "ai-message:older-ok",
          surface: "weekly_synthesis",
          scopeKey: "2026-08-02",
          stance: null,
          kind: "weekly",
          inputHash: "hash-older",
          promptVersion: "weekly_synthesis.v1",
          model: "local",
          status: "ok",
          bodyJson: "{}",
          bodyText: "Older",
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt: "2026-08-08T10:00:00.000Z",
        });
        await repository.saveAiMessage({
          id: "ai-message:fallback",
          surface: "weekly_synthesis",
          scopeKey: "2026-08-02",
          stance: null,
          kind: "weekly",
          inputHash: "hash-fallback",
          promptVersion: "weekly_synthesis.v1",
          model: "local",
          status: "fallback",
          bodyJson: "{}",
          bodyText: "Fallback",
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt: "2026-08-08T12:00:00.000Z",
        });

        await expect(
          repository.getLatestAiMessage("weekly_synthesis", "2026-08-02"),
        ).resolves.toEqual(expect.objectContaining({ id: "ai-message:fallback" }));
        await expect(
          repository.getLatestAiMessage("weekly_synthesis", "2026-08-02", "ok"),
        ).resolves.toEqual(expect.objectContaining({ id: "ai-message:older-ok" }));
      });

      it("getLatestAiMessage breaks createdAt ties by id descending", async () => {
        const repository = await factory();
        const createdAt = "2026-08-08T12:00:00.000Z";

        await repository.saveAiMessage({
          id: "ai-message:z",
          surface: "weekly_synthesis",
          scopeKey: "2026-08-02",
          stance: null,
          kind: "weekly",
          inputHash: "hash-z",
          promptVersion: "weekly_synthesis.v1",
          model: "local",
          status: "ok",
          bodyJson: "{}",
          bodyText: "Z",
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt,
        });
        await repository.saveAiMessage({
          id: "ai-message:a",
          surface: "weekly_synthesis",
          scopeKey: "2026-08-02",
          stance: null,
          kind: "weekly",
          inputHash: "hash-a",
          promptVersion: "weekly_synthesis.v1",
          model: "local",
          status: "ok",
          bodyJson: "{}",
          bodyText: "A",
          deltaClass: null,
          notified: false,
          tokensPrompt: null,
          tokensCompletion: null,
          latencyMs: null,
          createdAt,
        });

        await expect(
          repository.getLatestAiMessage("weekly_synthesis", "2026-08-02"),
        ).resolves.toEqual(expect.objectContaining({ id: "ai-message:z" }));
      });

      it("acceptAiProposal for weekly objectives is idempotent", async () => {
        const repository = await factory();
        const proposal = {
          id: "ai-proposal:objective",
          messageId: "ai-message:weekly",
          type: "weekly_objective" as const,
          payloadJson: JSON.stringify({
            title: "Lire 2h",
            kind: "manual",
            targetHours: null,
            rescuetimeKind: null,
            rescuetimeThing: null,
          }),
          status: "pending" as const,
          appliedEntityId: null,
          decidedAt: null,
          createdAt: "2026-08-29T08:00:00.000Z",
        };
        await repository.saveAiProposal(proposal);
        const objective = {
          id: "weekly-objective:objective",
          title: "Lire 2h",
          kind: "manual" as const,
          targetHours: null,
          rescuetimeKind: null,
          rescuetimeThing: null,
          sortOrder: 0,
          startsOnWeekStartDate: null,
          endsOnWeekStartDate: null,
          createdAt: "2026-08-29T08:00:00.000Z",
          updatedAt: "2026-08-29T08:00:00.000Z",
        };

        const first = await repository.acceptAiProposal(proposal.id, {
          kind: "weeklyObjective",
          objective: objective,
        });
        const second = await repository.acceptAiProposal(proposal.id, {
          kind: "weeklyObjective",
          objective: objective,
        });

        expect(first.effectApplied).toBe(true);
        expect(second.effectApplied).toBe(false);
        expect(first.appliedEntityId).toBe(second.appliedEntityId);
        expect(await repository.listWeeklyObjectives()).toHaveLength(1);
      });

      it.each(["dailyEntry", "weeklyReview", "monthlyReview"] as const)(
        "distinguishes repeat %s acceptance from a write and preserves manual edits",
        async (kind) => {
          const repository = await factory();
          const daily = createEmptyDailyEntry("2026-10-03");
          daily.morningIntention = "Coach draft";
          const weekly = createEmptyWeeklyReview("2026-09-27");
          weekly.notes.bilan = "Coach draft";
          const monthly = createEmptyMonthlyReview("2026-10");
          monthly.notes.bilan = "Coach draft";
          const patch = { notes: { bilan: "Coach draft" } };
          const effect: AcceptEffect =
            kind === "dailyEntry"
              ? { kind, date: daily.date, patch: { morningIntention: "Coach draft" } }
              : kind === "weeklyReview"
                ? { kind, weekStartDate: weekly.weekStartDate, patch }
                : { kind, monthKey: monthly.monthKey, patch };
          const proposal = {
            id: "ai-proposal:repeat-draft",
            messageId: "ai-message:repeat-draft",
            type:
              kind === "dailyEntry"
                ? ("intention_draft" as const)
                : ("review_section_draft" as const),
            payloadJson: JSON.stringify({ text: "Coach draft", sectionKey: "bilan" }),
            status: "pending" as const,
            appliedEntityId: null,
            decidedAt: null,
            createdAt: "2026-10-03T12:00:00.000Z",
          };
          await repository.saveAiProposal(proposal);
          const first = await repository.acceptAiProposal(proposal.id, effect);
          expect(first.effectApplied).toBe(true);
          let context: ProposalApplyContext;
          let readNote: () => Promise<string | undefined>;
          if (kind === "dailyEntry") {
            const manual = { ...daily, morningIntention: "Manual edit" };
            await repository.saveDailyEntry(manual);
            context = { acceptedDate: daily.date, dailyEntry: manual };
            readNote = async () => (await repository.getDailyEntry(daily.date))?.morningIntention;
          } else if (kind === "weeklyReview") {
            const manual = { ...weekly, notes: { ...weekly.notes, bilan: "Manual edit" } };
            await repository.saveWeeklyReview(manual);
            context = {
              acceptedDate: weekly.weekStartDate,
              weekly: { withReview: (_, work) => work(manual) },
            };
            readNote = async () =>
              (await repository.getWeeklyReview(weekly.weekStartDate))?.notes.bilan;
          } else {
            const manual = { ...monthly, notes: { ...monthly.notes, bilan: "Manual edit" } };
            await repository.saveMonthlyReview(manual);
            context = {
              acceptedDate: monthly.monthKey,
              monthly: { monthKey: monthly.monthKey, withReview: (_, work) => work(manual) },
            };
            readNote = async () =>
              (await repository.getMonthlyReview(monthly.monthKey))?.notes.bilan;
          }
          const repeat = await repository.acceptAiProposal(proposal.id, effect);
          expect(repeat.effectApplied).toBe(false);
          expect(repeat.appliedEntityId).toBe(first.appliedEntityId);
          const outcome = await applyCoachProposal(repository, proposal, context);
          expect(outcome).toMatchObject({ accepted: true, proposal: first.proposal });
          expect(outcome.dailyNote).toBeUndefined();
          expect(outcome.weeklyReview).toBeUndefined();
          expect(outcome.monthlyReview).toBeUndefined();
          expect(outcome.text).toBeUndefined();
          expect(await readNote()).toBe("Manual edit");
        },
      );

      it("acceptAiProposal for monthly reviews is idempotent", async () => {
        const repository = await factory();
        const proposal = {
          id: "ai-proposal:monthly-section",
          messageId: "ai-message:monthly",
          type: "review_section_draft" as const,
          payloadJson: JSON.stringify({ sectionKey: "bilan", text: "Note mensuelle" }),
          status: "pending" as const,
          appliedEntityId: null,
          decidedAt: null,
          createdAt: "2026-08-29T08:00:00.000Z",
        };
        await repository.saveAiProposal(proposal);
        const effect: AcceptEffect = {
          kind: "monthlyReview",
          monthKey: "2026-04",
          patch: { notes: { bilan: "Note mensuelle" } },
        };

        const first = await repository.acceptAiProposal(proposal.id, effect);
        const second = await repository.acceptAiProposal(proposal.id, effect);

        expect(first.effectApplied).toBe(true);
        expect(second.effectApplied).toBe(false);
        expect(first.appliedEntityId).toBe(second.appliedEntityId);
        expect(first.proposal.status).toBe("accepted");
        expect(second.proposal.status).toBe("accepted");
        await expect(repository.getMonthlyReview("2026-04")).resolves.toMatchObject({
          notes: expect.objectContaining({ bilan: "Note mensuelle" }),
        });
      });

      it("acceptAiProposal skips completed tasks", async () => {
        const repository = await factory();
        const timestamp = "2026-08-29T12:00:00.000Z";
        await repository.saveTask({
          id: "task:done",
          title: "Done",
          notes: "",
          status: "completed",
          bucket: "next_action",
          contextIds: [],
          projectId: null,
          parentTaskId: null,
          scheduledFor: null,
          deadline: null,
          recurringTemplateId: null,
          recurrenceDueDate: null,
          isRecurringInstance: false,
          completedAt: timestamp,
          recurrenceGroupId: null,
          pendingPastRecurrences: 0,
          plannedOrder: null,
          source: "manual",
          sourceExternalId: null,
          sourceUrl: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        });

        const proposal = {
          id: "ai-proposal:gtd",
          messageId: "ai-message:gtd",
          type: "gtd_action" as const,
          payloadJson: JSON.stringify({ taskId: "task:done", action: "drop", reason: "Stale" }),
          status: "pending" as const,
          appliedEntityId: null,
          decidedAt: null,
          createdAt: timestamp,
        };
        await repository.saveAiProposal(proposal);

        const result = await repository.acceptAiProposal(
          proposal.id,
          gtdAcceptEffectFromProposal(proposal, "2026-08-29"),
        );
        expect(result.appliedEntityId).toBeNull();
        expect(result.proposal.status).toBe("pending");
      });

      it("listDailyEntriesOnOrBefore returns history ending at the requested date", async () => {
        const repository = await factory();

        for (const date of ["2026-01-01", "2026-06-01", "2026-12-01"]) {
          await repository.saveDailyEntry(createEmptyDailyEntry(date));
        }

        const entries = await repository.listDailyEntriesOnOrBefore("2026-06-01", 10);
        expect(entries.map((entry) => entry.date)).toEqual(["2026-06-01", "2026-01-01"]);
      });

      it("listDailyEntriesInRange returns inclusive dates inside the window", async () => {
        const repository = await factory();

        for (const date of ["2026-03-31", "2026-04-01", "2026-04-30", "2026-05-01"]) {
          await repository.saveDailyEntry(createEmptyDailyEntry(date));
        }

        const entries = await repository.listDailyEntriesInRange("2026-04-01", "2026-04-30");
        expect(entries.map((entry) => entry.date)).toEqual(["2026-04-30", "2026-04-01"]);
      });

      it("decorates every daily entry read the same way", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));
        const repository = await factory();
        const today = "2026-04-08";

        await repository.createTask({
          id: "task-start",
          title: "Deja la hier",
          bucket: "next_action",
          createdAt: `${addDays(today, -1)}T08:00:00`,
        });
        await repository.saveDailyEntry(createEmptyDailyEntry(today));

        const fromGet = (await repository.getDailyEntry(today))?.suggestedMetrics;
        const [fromList] = await repository.listDailyEntries(10);
        const [fromOnOrBefore] = await repository.listDailyEntriesOnOrBefore(today, 10);
        const [fromRange] = await repository.listDailyEntriesInRange(today, today);

        expect(fromGet).toMatchObject({ tachesDebut: 1, pomodoris: 0 });
        expect(fromList?.suggestedMetrics).toEqual(fromGet);
        expect(fromOnOrBefore?.suggestedMetrics).toEqual(fromGet);
        expect(fromRange?.suggestedMetrics).toEqual(fromGet);
      });

      it("keeps entry, task and pomodoro reads side-effect free until reconcileDay runs", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-12T12:00:00.000Z"));
        const repository = await factory();
        const sunday = "2026-04-12";

        await repository.createTask({
          id: "task-next",
          title: "Avant dimanche",
          bucket: "next_action",
          createdAt: "2026-04-10T08:00:00",
        });
        await repository.createTask({
          id: "task-due",
          title: "Due aujourd'hui",
          bucket: "scheduled",
          scheduledFor: `${sunday}T09:00:00`,
          createdAt: "2026-04-09T08:00:00",
        });
        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:daily",
          title: "Quotidienne",
          notes: "",
          targetBucket: "next_action",
          contextIds: [],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [0],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 0,
          scheduledTime: null,
          startDate: sunday,
          status: "active",
          lastGeneratedForDate: null,
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-04-09T00:00:00.000Z",
          createdAt: "2026-04-09T00:00:00.000Z",
          updatedAt: "2026-04-09T00:00:00.000Z",
        });
        await repository.saveDailyEntry(createEmptyDailyEntry(sunday));
        const started = await repository.startPomodoro();
        expect(started.activeSession).not.toBeNull();
        vi.setSystemTime(new Date("2026-04-12T13:00:00.000Z"));

        const snapshot = async () => ({
          tasks: await repository.listTasks({ includeCompleted: true }),
          events: await repository.listTaskEvents(),
          templates: await repository.listRecurringTaskTemplates(),
          sessions: await repository.listPomodoroSessions(sunday),
        });
        const before = await snapshot();
        expect(before.sessions.map((session) => session.status)).toEqual(["running"]);

        await repository.listTasks();
        await repository.computeDailyTaskStats(sunday);
        await repository.getDailyTaskBreakdown(sunday);
        await repository.computeDailyPomodoroStats(sunday);
        await repository.getDailyEntry(sunday);
        await repository.listDailyEntries(10);
        await repository.listDailyEntriesOnOrBefore(sunday, 10);
        await repository.listDailyEntriesInRange(sunday, sunday);
        await repository.computeWeeklyReviewSummary("2026-04-12");
        await repository.computeMonthlyReviewSummary("2026-04");

        expect(await snapshot()).toEqual(before);
        await expect(repository.computeDailyPomodoroStats(sunday)).resolves.toMatchObject({
          completedFocusSessions: 0,
        });

        const result = await repository.reconcileDay(sunday);

        expect(result.generatedRecurrences).toBe(1);
        expect(result.promotedScheduled).toBe(1);
        expect(result.carryoverEvents).toBeGreaterThan(0);
        expect(result.pomodoroState.activeSession).toBeNull();
        expect(
          (await repository.listPomodoroSessions(sunday)).map((session) => session.status),
        ).toEqual(["completed"]);
        await expect(repository.computeDailyPomodoroStats(sunday)).resolves.toMatchObject({
          completedFocusSessions: 1,
        });
        const carryoverKeys = (await repository.listTaskEvents())
          .filter((event) => event.type === "weekly_carryover")
          .map((event) => event.dedupeKey);
        expect(carryoverKeys).toContain(`weekly_carryover:${sunday}:task-next`);
        expect(new Set(carryoverKeys).size).toBe(carryoverKeys.length);
      });

      it("reconcileDay is idempotent and never carries over for a future Sunday", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-12T12:00:00.000Z"));
        const repository = await factory();
        const sunday = "2026-04-12";

        await repository.createTask({
          id: "task-next",
          title: "Avant dimanche",
          bucket: "next_action",
          createdAt: "2026-04-10T08:00:00",
        });

        const first = await repository.reconcileDay(sunday);
        const eventsAfterFirst = await repository.listTaskEvents();
        const stats = await repository.computeDailyTaskStats(sunday);
        const second = await repository.reconcileDay(sunday);

        expect(first.carryoverEvents).toBe(1);
        expect(second).toMatchObject({
          generatedRecurrences: 0,
          promotedScheduled: 0,
          carryoverEvents: 0,
        });
        expect(await repository.listTaskEvents()).toEqual(eventsAfterFirst);
        await expect(repository.computeDailyTaskStats(sunday)).resolves.toEqual(stats);

        // Clock moves back before the Sunday; 2026-04-19 was never reconciled, so only the
        // `date <= today` clamp (not the dedupe key) keeps its carryover from being written.
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));
        const future = await repository.reconcileDay("2026-04-19");
        expect(future.carryoverEvents).toBe(0);
        const futureEvents = await repository.listTaskEvents();
        expect(
          futureEvents.filter((event) =>
            event.dedupeKey?.startsWith("weekly_carryover:2026-04-19:"),
          ),
        ).toEqual([]);
        expect(futureEvents.filter((event) => event.type === "weekly_carryover")).toHaveLength(1);

        const weekday = await repository.reconcileDay("2026-04-08");
        expect(weekday.carryoverEvents).toBe(0);
      });

      it("reconcileDay back-fills carryover for the most recent Sunday the app never reconciled", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-15T12:00:00.000Z"));
        const repository = await factory();
        const sunday = "2026-04-12";

        await repository.createTask({
          id: "task-before-sunday",
          title: "Avant dimanche",
          bucket: "next_action",
          createdAt: "2026-04-10T08:00:00",
        });
        await expect(repository.computeDailyTaskStats(sunday)).resolves.toMatchObject({
          tasksAdded: 0,
        });

        const result = await repository.reconcileDay("2026-04-15");

        expect(result.carryoverEvents).toBe(1);
        const carryoverKeys = (await repository.listTaskEvents())
          .filter((event) => event.type === "weekly_carryover")
          .map((event) => event.dedupeKey);
        expect(carryoverKeys).toEqual([`weekly_carryover:${sunday}:task-before-sunday`]);
        await expect(repository.computeDailyTaskStats(sunday)).resolves.toMatchObject({
          tasksAdded: 1,
        });

        await expect(repository.reconcileDay("2026-04-15")).resolves.toMatchObject({
          carryoverEvents: 0,
        });
      });

      it("listWeeklyReviewsOverlapping includes a week that started the previous month", async () => {
        const repository = await factory();

        await repository.saveWeeklyReview(createEmptyWeeklyReview("2026-03-22"));
        await repository.saveWeeklyReview(createEmptyWeeklyReview("2026-03-29"));

        const reviews = await repository.listWeeklyReviewsOverlapping("2026-04-01", "2026-04-30");
        expect(reviews.map((review) => review.weekStartDate)).toEqual(["2026-03-29"]);
      });

      it("listMonthlyReviewsOverlapping includes months that touch the window", async () => {
        const repository = await factory();

        await repository.saveMonthlyReview(createEmptyMonthlyReview("2026-03"));
        await repository.saveMonthlyReview(createEmptyMonthlyReview("2026-04"));
        await repository.saveMonthlyReview(createEmptyMonthlyReview("2026-05"));

        const reviews = await repository.listMonthlyReviewsOverlapping("2026-04-01", "2026-04-30");
        expect(reviews.map((review) => review.monthKey)).toEqual(["2026-04"]);
      });

      // Parity regression (issue #106): `listTaskEvents` must return events in chronological
      // `eventAt` order in every implementation, not incidental insertion/table order.
      it("listTaskEvents returns events ordered by eventAt regardless of insertion order", async () => {
        const repository = await factory();

        const later = await repository.createTask({
          id: "task-later",
          title: "Plus tard",
          bucket: "next_action",
        });
        await repository.saveTask({ ...later, updatedAt: "2026-06-01T09:00:00.000Z" });

        const earlier = await repository.createTask({
          id: "task-earlier",
          title: "Plus tot",
          bucket: "next_action",
        });
        await repository.saveTask({ ...earlier, updatedAt: "2026-01-01T09:00:00.000Z" });

        const events = await repository.listTaskEvents({ types: ["task_created"] });
        const eventAts = events.map((event) => event.eventAt);
        expect(eventAts).toEqual([...eventAts].sort((a, b) => a.localeCompare(b)));
        expect(events.map((event) => event.taskId)).toEqual(["task-later", "task-earlier"]);
      });

      // Parity regression (issue #106): a new recurrence occurrence must pick up the template's
      // *current* contextIds/projectId, even when the previous occurrence had its contextIds or
      // projectId edited independently (an "occurrence"-scope edit, or any other direct save).
      // Title/notes are the one exception — those are deliberately carried over from the active
      // task so occurrence-level renames survive regeneration.
      it("generateDueRecurringTasks reapplies the template's current contextIds/projectId on the next occurrence", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-01T12:00:00.000Z"));

        const repository = await factory();
        await repository.saveContext({
          id: "context:office",
          name: "Bureau",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
        await repository.saveContext({
          id: "context:home",
          name: "Maison",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:standup-context",
          title: "Standup",
          notes: "",
          targetBucket: "next_action",
          contextIds: ["context:office"],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [0],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 6,
          scheduledTime: null,
          startDate: "2026-04-01",
          status: "active",
          lastGeneratedForDate: null,
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-04-01T00:00:00.000Z",
          createdAt: "2026-04-01T00:00:00.000Z",
          updatedAt: "2026-04-01T00:00:00.000Z",
        });

        await repository.generateDueRecurringTasks("2026-04-01");
        const [generated] = await repository.listTasks({ includeCompleted: true });
        expect(generated.contextIds).toEqual(["context:office"]);

        // Directly edit the active occurrence's contextIds and title, independent of the
        // template (equivalent to an `applyRecurringEditScope(..., "occurrence", ...)` edit).
        await repository.saveTask({
          ...generated,
          contextIds: ["context:home"],
          title: "Standup (renomme)",
        });

        // Advance to the next due day: a fresh occurrence is generated on the *same* task row.
        vi.setSystemTime(new Date("2026-04-02T12:00:00.000Z"));
        await repository.generateDueRecurringTasks("2026-04-02");

        const [regenerated] = await repository.listTasks({ includeCompleted: true });
        expect(regenerated.contextIds).toEqual(["context:office"]);
        expect(regenerated.title).toBe("Standup (renomme)");
      });
    });

    describe("pomodoro range read", () => {
      it("returns the same sessions as the daily reads, a running one included", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          const repository = await factory();
          for (const day of ["2026-04-11", "2026-04-12"]) {
            vi.setSystemTime(new Date(`${day}T12:00:00.000Z`));
            const state = await repository.startPomodoro({ title: "Focus" });
            await repository.stopPomodoroSession(state.activeSession?.id as string, "cancelled");
          }
          vi.setSystemTime(new Date("2026-04-13T12:00:00.000Z"));
          await repository.startPomodoro({ title: "Focus" });

          const daily = [
            ...(await repository.listPomodoroSessions("2026-04-13")),
            ...(await repository.listPomodoroSessions("2026-04-12")),
            ...(await repository.listPomodoroSessions("2026-04-11")),
          ];
          const range = await repository.listPomodoroSessionsBetween("2026-04-11", "2026-04-13");

          expect(range).toEqual(daily);
          expect(range.map((session) => session.status)).toEqual([
            "running",
            "cancelled",
            "cancelled",
          ]);
          expect(range[0].segments).toHaveLength(1);
          await expect(
            repository.listPomodoroSessionsBetween("2026-05-01", "2026-05-07"),
          ).resolves.toEqual([]);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe("daily entry views", () => {
      it("gives every date asked, stored or not, decorated like the daily read", async () => {
        const repository = await factory();
        await repository.saveDailyEntry({
          ...createEmptyDailyEntry("2026-04-11"),
          morningIntention: "Avancer",
        });

        const views = await repository.listDailyEntryViews(["2026-04-12", "2026-04-11"]);

        expect(views.map((entry) => entry.date)).toEqual(["2026-04-12", "2026-04-11"]);
        expect(views[1]).toEqual(await repository.getDailyEntry("2026-04-11"));
        expect(views[0].suggestedMetrics).toMatchObject({ pomodoris: 0, tachesRealises: 0 });
        await expect(repository.getDailyEntry("2026-04-12")).resolves.toBeNull();
      });
    });

    describe("planned tasks", () => {
      const makeProject = async (
        repository: AppRepository,
        id: string,
        status: "active" | "on_hold" = "active",
      ) =>
        repository.saveProject({
          id,
          title: `Projet ${id}`,
          status,
          statusChangedAt: "2026-01-01T00:00:00.000Z",
          notes: "",
          contextIds: [],
          source: "manual",
          sourceExternalId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

      it("rejects a projectless planned task on create", async () => {
        const repository = await factory();

        await expect(
          repository.createTask({ title: "Sans projet", bucket: "planned" }),
        ).rejects.toThrow();
      });

      it("rejects a planned task creation referencing a project that does not exist", async () => {
        const repository = await factory();

        await expect(
          repository.createTask({
            title: "Orpheline",
            bucket: "planned",
            projectId: "project:missing",
          }),
        ).rejects.toThrow();
      });

      it("rejects saving a task into Planned when its project does not exist", async () => {
        const repository = await factory();
        await makeProject(repository, "project:planned-save");

        const task = await repository.createTask({
          title: "A basculer",
          bucket: "next_action",
          projectId: "project:planned-save",
        });

        await expect(
          repository.saveTask({ ...task, bucket: "planned", projectId: "project:missing" }),
        ).rejects.toThrow();
      });

      it("rejects reassigning a Planned task to a project that does not exist", async () => {
        const repository = await factory();
        await makeProject(repository, "project:planned-reassign");
        await repository.createTask({
          title: "Bloqueur",
          bucket: "next_action",
          projectId: "project:planned-reassign",
        });

        const planned = await repository.createTask({
          title: "A reassigner",
          bucket: "planned",
          projectId: "project:planned-reassign",
        });

        await expect(
          repository.saveTask({ ...planned, projectId: "project:missing" }),
        ).rejects.toThrow();
      });

      it("does not coerce a Planned task with scheduledFor into Scheduled on create", async () => {
        const repository = await factory();
        await makeProject(repository, "project:planned-create");
        // Keep an existing active next action so the new planned task is not itself
        // immediately auto-promoted, which would otherwise obscure the bucket assertion below.
        await repository.createTask({
          title: "Bloqueur",
          bucket: "next_action",
          projectId: "project:planned-create",
        });

        const task = await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:planned-create",
          scheduledFor: "2026-05-01T09:00:00.000Z",
        });

        expect(task.bucket).toBe("planned");
        expect(task.scheduledFor).toBe("2026-05-01T09:00:00.000Z");
        expect(task.plannedOrder).toBe(0);
      });

      it("appends new planned tasks in contiguous order and auto-promotes the first when eligible", async () => {
        const repository = await factory();
        await makeProject(repository, "project:queue");

        const first = await repository.createTask({
          title: "Un",
          bucket: "planned",
          projectId: "project:queue",
        });
        const second = await repository.createTask({
          title: "Deux",
          bucket: "planned",
          projectId: "project:queue",
        });

        // The project had zero active next actions, so the first planned task is auto-promoted
        // immediately after being durably inserted.
        const tasks = await repository.listTasks({
          projectId: "project:queue",
          includeCompleted: true,
        });
        const promoted = tasks.find((task) => task.id === first.id)!;
        const remaining = tasks.find((task) => task.id === second.id)!;
        expect(promoted.bucket).toBe("next_action");
        expect(promoted.plannedOrder).toBeNull();
        expect(remaining.bucket).toBe("planned");
        expect(remaining.plannedOrder).toBe(0);
      });

      it("does not auto-promote for an inactive project", async () => {
        const repository = await factory();
        await makeProject(repository, "project:paused", "on_hold");

        const task = await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:paused",
        });

        expect(task.bucket).toBe("planned");
      });

      it("promotePlannedTask explicitly promotes without touching sibling order semantics", async () => {
        const repository = await factory();
        await makeProject(repository, "project:manual");
        await repository.createTask({
          title: "Existante",
          bucket: "next_action",
          projectId: "project:manual",
        });
        const planned = await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:manual",
        });

        // A next action already exists, so creation itself must not have auto-promoted it.
        expect(planned.bucket).toBe("planned");

        const promoted = await repository.promotePlannedTask(planned.id);
        expect(promoted.bucket).toBe("next_action");
        expect(promoted.scheduledFor).toBeNull();
        expect(promoted.plannedOrder).toBeNull();
      });

      it("rejects promoting a task from an inactive project", async () => {
        const repository = await factory();
        await makeProject(repository, "project:onhold", "on_hold");
        const planned = await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:onhold",
        });

        await expect(repository.promotePlannedTask(planned.id)).rejects.toThrow();
      });

      it("movePlannedTask swaps adjacent siblings and is a no-op at boundaries", async () => {
        const repository = await factory();
        await makeProject(repository, "project:order");
        await repository.createTask({
          title: "Bloqueur",
          bucket: "next_action",
          projectId: "project:order",
        });
        const a = await repository.createTask({
          title: "A",
          bucket: "planned",
          projectId: "project:order",
        });
        const b = await repository.createTask({
          title: "B",
          bucket: "planned",
          projectId: "project:order",
        });

        const swapped = await repository.movePlannedTask(b.id, "up");
        expect(swapped.find((task) => task.id === a.id)?.plannedOrder).toBe(1);
        expect(swapped.find((task) => task.id === b.id)?.plannedOrder).toBe(0);

        const boundary = await repository.movePlannedTask(b.id, "up");
        expect(boundary).toHaveLength(1);
      });

      it("rejects a cross-project move as a no-op-safe error", async () => {
        const repository = await factory();
        await makeProject(repository, "project:x");
        const task = await repository.createTask({
          title: "Solo",
          bucket: "next_action",
          projectId: "project:x",
        });

        await expect(repository.movePlannedTask(task.id, "up")).rejects.toThrow();
      });

      it("moving a planned task to another project appends at destination and compacts the source", async () => {
        const repository = await factory();
        await makeProject(repository, "project:src");
        await makeProject(repository, "project:dst");
        await repository.createTask({
          title: "Bloqueur",
          bucket: "next_action",
          projectId: "project:src",
        });
        await repository.createTask({
          title: "Bloqueur2",
          bucket: "next_action",
          projectId: "project:dst",
        });
        const a = await repository.createTask({
          title: "A",
          bucket: "planned",
          projectId: "project:src",
        });
        const b = await repository.createTask({
          title: "B",
          bucket: "planned",
          projectId: "project:src",
        });

        await repository.saveTask({ ...a, projectId: "project:dst" });

        const tasks = await repository.listTasks({ includeCompleted: true });
        const movedA = tasks.find((task) => task.id === a.id)!;
        const compactedB = tasks.find((task) => task.id === b.id)!;
        expect(movedA.projectId).toBe("project:dst");
        expect(movedA.plannedOrder).toBe(0);
        expect(compactedB.plannedOrder).toBe(0);
      });

      it("completing the only next action auto-promotes the earliest planned task", async () => {
        const repository = await factory();
        await makeProject(repository, "project:complete");
        const active = await repository.createTask({
          title: "Active",
          bucket: "next_action",
          projectId: "project:complete",
        });
        const planned = await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:complete",
        });

        await repository.completeTask(active.id);

        const tasks = await repository.listTasks({
          projectId: "project:complete",
          includeCompleted: true,
        });
        expect(tasks.find((task) => task.id === planned.id)?.bucket).toBe("next_action");
      });

      it("scheduleTask on an active Planned task preserves bucket while setting or clearing the date", async () => {
        const repository = await factory();
        await makeProject(repository, "project:sched");
        await repository.createTask({
          title: "Bloqueur",
          bucket: "next_action",
          projectId: "project:sched",
        });
        const planned = await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:sched",
        });

        const withDate = await repository.scheduleTask(planned.id, "2026-06-01T09:00:00.000Z");
        expect(withDate.bucket).toBe("planned");
        expect(withDate.scheduledFor).toBe("2026-06-01T09:00:00.000Z");

        const cleared = await repository.scheduleTask(planned.id, null);
        expect(cleared.bucket).toBe("planned");
        expect(cleared.scheduledFor).toBeNull();
      });

      it("acceptAiProposal for GTD remains idempotent and reconciles the project atomically", async () => {
        const repository = await factory();
        await makeProject(repository, "project:ai");
        const active = await repository.createTask({
          title: "Active",
          bucket: "next_action",
          projectId: "project:ai",
          id: "task:ai-active",
        });
        await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:ai",
          id: "task:ai-planned",
        });

        const proposal = {
          id: "ai-proposal:drop",
          messageId: "ai-message:drop",
          type: "gtd_action" as const,
          payloadJson: JSON.stringify({ taskId: active.id, action: "drop", reason: "Obsolete" }),
          status: "pending" as const,
          appliedEntityId: null,
          decidedAt: null,
          createdAt: "2026-06-01T00:00:00.000Z",
        };
        await repository.saveAiProposal(proposal);

        const first = await repository.acceptAiProposal(
          proposal.id,
          gtdAcceptEffectFromProposal(proposal, "2026-06-01"),
        );
        expect(first.appliedEntityId).toBe(active.id);
        expect(first.proposal.status).toBe("accepted");

        const afterDrop = await repository.listTasks({
          projectId: "project:ai",
          includeCompleted: true,
        });
        expect(afterDrop.find((task) => task.id === "task:ai-planned")?.bucket).toBe("next_action");

        const second = await repository.acceptAiProposal(
          proposal.id,
          gtdAcceptEffectFromProposal(proposal, "2026-06-01"),
        );
        expect(second.proposal.status).toBe("accepted");
        expect(second.appliedEntityId).toBe(active.id);

        // A repeat call must not promote yet another planned task.
        const afterSecond = await repository.listTasks({
          projectId: "project:ai",
          includeCompleted: true,
        });
        const activeNextActionCount = afterSecond.filter(
          (task) => task.status === "active" && task.bucket === "next_action",
        ).length;
        expect(activeNextActionCount).toBe(1);
      });
    });

    describe("scheduled date promotion", () => {
      const makeProject = async (repository: AppRepository, id: string) =>
        repository.saveProject({
          id,
          title: `Projet ${id}`,
          status: "active",
          statusChangedAt: "2026-01-01T00:00:00.000Z",
          notes: "",
          contextIds: [],
          source: "manual",
          sourceExternalId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

      it("promotes due and overdue scheduled tasks, clears scheduledFor, and is idempotent", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-12T18:00:00.000Z"));

        const repository = await factory();
        const due = await repository.createTask({
          title: "Due today",
          bucket: "scheduled",
          scheduledFor: "2026-01-12T15:00:00",
        });
        const overdue = await repository.createTask({
          title: "Overdue",
          bucket: "scheduled",
          scheduledFor: "2026-01-05T09:00:00",
        });
        const future = await repository.createTask({
          title: "Tomorrow",
          bucket: "scheduled",
          scheduledFor: "2026-01-13T09:00:00",
        });

        const firstCount = await repository.promoteDueScheduledTasks("2026-01-12");
        expect(firstCount).toBe(2);
        const secondCount = await repository.promoteDueScheduledTasks("2026-01-12");
        expect(secondCount).toBe(0);

        const tasks = await repository.listTasks({ includeCompleted: true });
        expect(tasks.find((task) => task.id === due.id)).toMatchObject({
          bucket: "next_action",
          scheduledFor: null,
        });
        expect(tasks.find((task) => task.id === overdue.id)).toMatchObject({
          bucket: "next_action",
          scheduledFor: null,
        });
        expect(tasks.find((task) => task.id === future.id)).toMatchObject({
          bucket: "scheduled",
          scheduledFor: "2026-01-13T09:00:00",
        });

        const breakdown = await repository.getDailyTaskBreakdown("2026-01-12");
        expect(breakdown.addedTasks.map((task) => task.id)).toEqual(
          expect.arrayContaining([due.id, overdue.id]),
        );
      });

      it("does not promote a planned task whose reused date has arrived", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-12T18:00:00.000Z"));

        const repository = await factory();
        await makeProject(repository, "project:planned-date");
        await repository.createTask({
          title: "Bloqueur",
          bucket: "next_action",
          projectId: "project:planned-date",
        });
        const planned = await repository.createTask({
          title: "Planifiee",
          bucket: "planned",
          projectId: "project:planned-date",
          scheduledFor: "2026-01-12T15:00:00",
        });

        expect(await repository.promoteDueScheduledTasks("2026-01-12")).toBe(0);
        const stored = await repository.listTasks({ includeCompleted: true });
        expect(stored.find((task) => task.id === planned.id)).toMatchObject({
          bucket: "planned",
          scheduledFor: "2026-01-12T15:00:00",
        });
      });

      it("promotes a just-generated due scheduled recurrence when run after generation", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-12T18:00:00.000Z"));

        const repository = await factory();
        await repository.saveRecurringTaskTemplate({
          id: "recurring-template:standup",
          title: "Standup",
          notes: "",
          targetBucket: "scheduled",
          contextIds: [],
          projectId: null,
          ruleType: "daily",
          dailyInterval: 1,
          weeklyInterval: 1,
          weeklyDays: [0],
          monthlyMode: "day_of_month",
          dayOfMonth: 1,
          nthWeek: 1,
          weekday: 6,
          scheduledTime: "09:00",
          startDate: "2026-01-12",
          status: "active",
          lastGeneratedForDate: null,
          pendingMissedOccurrences: 0,
          statusChangedAt: "2026-01-12T00:00:00.000Z",
          createdAt: "2026-01-12T00:00:00.000Z",
          updatedAt: "2026-01-12T00:00:00.000Z",
        });

        await repository.generateDueRecurringTasks("2026-01-12");
        expect(await repository.promoteDueScheduledTasks("2026-01-12")).toBe(1);
        const after = await repository.listTasks({ includeCompleted: true });
        expect(after[0]).toMatchObject({
          bucket: "next_action",
          scheduledFor: null,
          isRecurringInstance: true,
          recurrenceDueDate: "2026-01-12",
        });
      });

      it("does not promote a future scheduled task when computing stats for that future date", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-12T18:00:00.000Z"));

        const repository = await factory();
        await repository.createTask({
          title: "Future",
          bucket: "scheduled",
          scheduledFor: "2026-01-20T09:00:00",
        });

        await repository.computeDailyTaskStats("2026-01-20");

        expect(await repository.promoteDueScheduledTasks("2026-01-20")).toBe(1);
      });
    });

    describe("calendar sync", () => {
      const connectedSettings = () => ({
        ...defaultCalendarSyncSettings("2026-01-01T00:00:00.000Z"),
        enabled: true,
        connectedAccountId: "account:1",
        calendarId: "calendar:trackdidia",
        state: "active" as const,
      });

      it("returns default settings before any save", async () => {
        const repository = await factory();
        await expect(repository.getCalendarSyncSettings()).resolves.toMatchObject({
          enabled: false,
          state: "disconnected",
          generation: 1,
        });
      });

      it("round-trips saved settings", async () => {
        const repository = await factory();
        await repository.saveCalendarSyncSettings(connectedSettings());
        await expect(repository.getCalendarSyncSettings()).resolves.toMatchObject({
          enabled: true,
          connectedAccountId: "account:1",
          calendarId: "calendar:trackdidia",
          state: "active",
        });
      });

      it("bumps generation and clears links when the connected account changes", async () => {
        const repository = await factory();
        const first = await repository.saveCalendarSyncSettings(connectedSettings());
        expect(first.generation).toBe(1);
        await repository.saveCalendarSyncLink({
          taskId: "task:1",
          occurrenceKey: "2026-01-12",
          calendarId: "calendar:trackdidia",
          eventId: "event:1",
          generation: 1,
          state: "synced",
          payloadSignature: "{}",
          eventStartAt: "2026-01-12T09:00:00",
          detachReason: null,
          failureCount: 0,
          lastError: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });

        const second = await repository.saveCalendarSyncSettings({
          ...connectedSettings(),
          generation: first.generation,
          connectedAccountId: "account:2",
        });
        expect(second.generation).toBe(2);
        await expect(repository.listCalendarSyncLinks()).resolves.toEqual([]);
      });

      it("does not bump generation on a plain disconnect", async () => {
        const repository = await factory();
        const first = await repository.saveCalendarSyncSettings(connectedSettings());
        const second = await repository.saveCalendarSyncSettings({
          ...first,
          enabled: false,
          state: "disconnected",
        });
        expect(second.generation).toBe(first.generation);
      });

      it("saves, lists, gets, detaches, deletes and clears links", async () => {
        const repository = await factory();
        const link = {
          taskId: "task:1",
          occurrenceKey: "2026-01-12",
          calendarId: "calendar:trackdidia",
          eventId: "event:1",
          generation: 1,
          state: "synced" as const,
          payloadSignature: "{}",
          eventStartAt: "2026-01-12T09:00:00",
          detachReason: null,
          failureCount: 0,
          lastError: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        };
        await repository.saveCalendarSyncLink(link);
        await expect(repository.getCalendarSyncLink("task:1", "2026-01-12")).resolves.toMatchObject(
          {
            taskId: "task:1",
            state: "synced",
          },
        );
        await expect(repository.listCalendarSyncLinks()).resolves.toHaveLength(1);

        await repository.detachCalendarSyncLink("task:1", "2026-01-12", "completed");
        await expect(repository.getCalendarSyncLink("task:1", "2026-01-12")).resolves.toMatchObject(
          {
            state: "detached",
            detachReason: "completed",
          },
        );

        await repository.deleteCalendarSyncLink("task:1", "2026-01-12");
        await expect(repository.getCalendarSyncLink("task:1", "2026-01-12")).resolves.toBeNull();

        await repository.saveCalendarSyncLink(link);
        await repository.clearCalendarSyncLinks();
        await expect(repository.listCalendarSyncLinks()).resolves.toEqual([]);
      });

      describe("promotion capture", () => {
        it("captures a recurring occurrence promoted by the reconciler", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));

          const repository = await factory();
          await repository.saveCalendarSyncSettings(connectedSettings());
          await repository.saveRecurringTaskTemplate({
            id: "recurring-template:standup",
            title: "Standup",
            notes: "",
            targetBucket: "scheduled",
            contextIds: [],
            projectId: null,
            ruleType: "daily",
            dailyInterval: 1,
            weeklyInterval: 1,
            weeklyDays: [0],
            monthlyMode: "day_of_month",
            dayOfMonth: 1,
            nthWeek: 1,
            weekday: 6,
            scheduledTime: "09:00",
            startDate: "2026-01-12",
            status: "active",
            lastGeneratedForDate: null,
            pendingMissedOccurrences: 0,
            statusChangedAt: "2026-01-12T00:00:00.000Z",
            createdAt: "2026-01-12T00:00:00.000Z",
            updatedAt: "2026-01-12T00:00:00.000Z",
          });

          await repository.generateDueRecurringTasks("2026-01-12");
          await repository.promoteDueScheduledTasks("2026-01-12");

          const tasks = await repository.listTasks();
          expect(tasks).toHaveLength(1);
          expect(tasks[0]).toMatchObject({ bucket: "next_action", scheduledFor: null });

          const links = await repository.listCalendarSyncLinks();
          expect(links).toHaveLength(1);
          expect(links[0]).toMatchObject({
            taskId: tasks[0].id,
            occurrenceKey: "2026-01-12",
            state: "pending",
            eventId: null,
          });
          const payload = JSON.parse(links[0].payloadSignature) as { start: { dateTime: string } };
          // America/Toronto is UTC-5 in January: 09:00 local is 14:00 UTC.
          expect(payload.start.dateTime).toBe("2026-01-12T14:00:00.000Z");
        });

        it("captures a task dated later today, promoted by the reconciler", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));

          const repository = await factory();
          await repository.saveCalendarSyncSettings(connectedSettings());
          const task = await repository.createTask({
            title: "Plus tard aujourd'hui",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T20:00:00",
          });

          await repository.promoteDueScheduledTasks("2026-01-12");

          const link = await repository.getCalendarSyncLink(task.id, "2026-01-12");
          expect(link).toMatchObject({ state: "pending", eventId: null });
        });

        it("captures nothing when sync is disabled", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));

          const repository = await factory();
          await repository.saveCalendarSyncSettings({ ...connectedSettings(), enabled: false });
          const task = await repository.createTask({
            title: "Due today",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T09:00:00",
          });

          await repository.promoteDueScheduledTasks("2026-01-12");

          await expect(repository.getCalendarSyncLink(task.id, "2026-01-12")).resolves.toBeNull();
        });

        it("captures nothing when disconnected", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));

          const repository = await factory();
          await repository.saveCalendarSyncSettings({
            ...connectedSettings(),
            enabled: true,
            state: "disconnected",
          });
          const task = await repository.createTask({
            title: "Due today",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T09:00:00",
          });

          await repository.promoteDueScheduledTasks("2026-01-12");

          await expect(repository.getCalendarSyncLink(task.id, "2026-01-12")).resolves.toBeNull();
        });

        it("captures while needs_confirmation is pending", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));

          const repository = await factory();
          await repository.saveCalendarSyncSettings({
            ...connectedSettings(),
            state: "needs_confirmation",
          });
          const task = await repository.createTask({
            title: "Due today",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T09:00:00",
          });

          await repository.promoteDueScheduledTasks("2026-01-12");

          await expect(
            repository.getCalendarSyncLink(task.id, "2026-01-12"),
          ).resolves.toMatchObject({
            state: "pending",
          });
        });

        it("leaves an unchanged synced link alone", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));

          const repository = await factory();
          await repository.saveCalendarSyncSettings(connectedSettings());
          const task = await repository.createTask({
            title: "Due today",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T09:00:00",
          });
          await repository.promoteDueScheduledTasks("2026-01-12");
          const captured = await repository.getCalendarSyncLink(task.id, "2026-01-12");
          const synced = await repository.saveCalendarSyncLink({
            ...captured!,
            state: "synced",
            eventId: "event:1",
          });

          vi.setSystemTime(new Date("2026-01-12T07:00:00.000Z"));
          await repository.promoteDueScheduledTasks("2026-01-12");

          await expect(repository.getCalendarSyncLink(task.id, "2026-01-12")).resolves.toEqual(
            synced,
          );
        });

        it("turns a synced link into a pending update when the task was edited before promotion", async () => {
          vi.useFakeTimers();
          // Not yet due: the task is still Scheduled, not promoted.
          vi.setSystemTime(new Date("2026-01-11T12:00:00.000Z"));

          const repository = await factory();
          const settings = await repository.saveCalendarSyncSettings(connectedSettings());
          const task = await repository.createTask({
            title: "Original title",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T09:00:00",
          });
          const { signature } = buildCalendarSyncSignatureForTask(task, settings);
          await repository.saveCalendarSyncLink({
            taskId: task.id,
            occurrenceKey: "2026-01-12",
            calendarId: settings.calendarId ?? "",
            eventId: "event:1",
            generation: settings.generation,
            state: "synced",
            payloadSignature: signature,
            eventStartAt: task.scheduledFor as string,
            detachReason: null,
            failureCount: 0,
            lastError: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          });

          await repository.saveTask({ ...task, title: "Edited title" });

          // Now due: the reconciler promotes it, and the capture notices the edit.
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));
          await repository.promoteDueScheduledTasks("2026-01-12");

          const afterPromotion = await repository.getCalendarSyncLink(task.id, "2026-01-12");
          expect(afterPromotion).toMatchObject({ state: "pending", eventId: "event:1" });
        });

        it("detaches an unchanged synced link as promoted when its Scheduled task is promoted", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-11T12:00:00.000Z"));

          const repository = await factory();
          const settings = await repository.saveCalendarSyncSettings(connectedSettings());
          const task = await repository.createTask({
            title: "Unchanged",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T09:00:00",
          });
          const { signature } = buildCalendarSyncSignatureForTask(task, settings);
          await repository.saveCalendarSyncLink({
            taskId: task.id,
            occurrenceKey: "2026-01-12",
            calendarId: settings.calendarId ?? "",
            eventId: "event:1",
            generation: settings.generation,
            state: "synced",
            payloadSignature: signature,
            eventStartAt: task.scheduledFor as string,
            detachReason: null,
            failureCount: 0,
            lastError: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          });

          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));
          await repository.promoteDueScheduledTasks("2026-01-12");

          await expect(
            repository.getCalendarSyncLink(task.id, "2026-01-12"),
          ).resolves.toMatchObject({
            state: "detached",
            detachReason: "promoted",
            eventId: "event:1",
          });
        });

        it("preserves terminal detachments when their Scheduled task is promoted", async () => {
          for (const detachReason of [
            "missing_remote",
            "completed",
            "cancelled",
            "unscheduled",
            "task_deleted",
          ] as const) {
            vi.useFakeTimers();
            vi.setSystemTime(new Date("2026-01-11T12:00:00.000Z"));

            const repository = await factory();
            const settings = await repository.saveCalendarSyncSettings(connectedSettings());
            const task = await repository.createTask({
              title: `Terminal ${detachReason}`,
              bucket: "scheduled",
              scheduledFor: "2026-01-12T09:00:00",
            });
            const { signature } = buildCalendarSyncSignatureForTask(task, settings);
            const terminal = await repository.saveCalendarSyncLink({
              taskId: task.id,
              occurrenceKey: "2026-01-12",
              calendarId: settings.calendarId ?? "",
              eventId: null,
              generation: settings.generation,
              state: "detached",
              payloadSignature: signature,
              eventStartAt: task.scheduledFor as string,
              detachReason,
              failureCount: 0,
              lastError: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            });

            vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));
            await repository.promoteDueScheduledTasks("2026-01-12");

            await expect(repository.getCalendarSyncLink(task.id, "2026-01-12")).resolves.toEqual(
              terminal,
            );
          }
        });

        it("writes nothing when sync is off and there is no existing link", async () => {
          vi.useFakeTimers();
          vi.setSystemTime(new Date("2026-01-12T06:00:00.000Z"));

          const repository = await factory();
          await repository.createTask({
            title: "Due today",
            bucket: "scheduled",
            scheduledFor: "2026-01-12T09:00:00",
          });

          await repository.promoteDueScheduledTasks("2026-01-12");

          await expect(repository.listCalendarSyncLinks()).resolves.toEqual([]);
        });
      });
    });

    describe("RescueTime snapshot cache", () => {
      const entry = (overrides: Partial<RescueTimeSnapshotCacheEntry> = {}) => ({
        weekStartDate: "2026-08-02",
        kind: "goals" as const,
        credentialFingerprint: "fp-a",
        payloadJson: JSON.stringify({ items: [] }),
        fetchedAt: "2026-08-05T10:00:00.000Z",
        ...overrides,
      });

      it("returns null on a miss and round-trips a saved entry", async () => {
        const repository = await factory();
        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-a"),
        ).resolves.toBeNull();

        await repository.saveRescueTimeSnapshotCache(entry());

        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-a"),
        ).resolves.toEqual(entry());
      });

      it("normalizes the week start on write and read", async () => {
        const repository = await factory();
        await repository.saveRescueTimeSnapshotCache(entry({ weekStartDate: "2026-08-05" }));

        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-04", "goals", "fp-a"),
        ).resolves.toMatchObject({ weekStartDate: "2026-08-02" });
      });

      it("upserts on the same key", async () => {
        const repository = await factory();
        await repository.saveRescueTimeSnapshotCache(entry({ payloadJson: '{"pulse":1}' }));
        await repository.saveRescueTimeSnapshotCache(
          entry({ payloadJson: '{"pulse":2}', fetchedAt: "2026-08-06T10:00:00.000Z" }),
        );

        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-a"),
        ).resolves.toMatchObject({
          payloadJson: '{"pulse":2}',
          fetchedAt: "2026-08-06T10:00:00.000Z",
        });
      });

      it("isolates entries per fingerprint and kind", async () => {
        const repository = await factory();
        await repository.saveRescueTimeSnapshotCache(entry({ payloadJson: "A" }));
        await repository.saveRescueTimeSnapshotCache(
          entry({ credentialFingerprint: "fp-b", payloadJson: "B" }),
        );

        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-a"),
        ).resolves.toMatchObject({ payloadJson: "A" });
        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-b"),
        ).resolves.toMatchObject({ payloadJson: "B" });
        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "pulse", "fp-a"),
        ).resolves.toBeNull();
      });

      it("prune keeps only the given fingerprint", async () => {
        const repository = await factory();
        await repository.saveRescueTimeSnapshotCache(entry());
        await repository.saveRescueTimeSnapshotCache(entry({ credentialFingerprint: "fp-b" }));

        await repository.pruneRescueTimeSnapshotCache("fp-b");

        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-a"),
        ).resolves.toBeNull();
        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-b"),
        ).resolves.not.toBeNull();
      });

      it("prune with null clears everything", async () => {
        const repository = await factory();
        await repository.saveRescueTimeSnapshotCache(entry());
        await repository.saveRescueTimeSnapshotCache(entry({ credentialFingerprint: "fp-b" }));

        await repository.pruneRescueTimeSnapshotCache(null);

        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-a"),
        ).resolves.toBeNull();
        await expect(
          repository.getRescueTimeSnapshotCache("2026-08-02", "goals", "fp-b"),
        ).resolves.toBeNull();
      });

      describe("mergeRescueTimeObjectiveSecondsCache", () => {
        const readMerged = async (repository: AppRepository, fingerprint = "fp-a") => {
          const cached = await repository.getRescueTimeSnapshotCache(
            "2026-08-02",
            "objective_seconds",
            fingerprint,
          );
          return cached ? JSON.parse(cached.payloadJson) : null;
        };

        it("keeps disjoint ids from two overlapping merges", async () => {
          const repository = await factory();
          await Promise.all([
            repository.mergeRescueTimeObjectiveSecondsCache({
              weekStartDate: "2026-08-02",
              credentialFingerprint: "fp-a",
              values: { one: { seconds: 10, fetchedAt: "2026-08-03T10:00:00.000Z" } },
              fetchedAt: "2026-08-03T10:00:00.000Z",
            }),
            repository.mergeRescueTimeObjectiveSecondsCache({
              weekStartDate: "2026-08-02",
              credentialFingerprint: "fp-a",
              values: { two: { seconds: 20, fetchedAt: "2026-08-03T10:00:01.000Z" } },
              fetchedAt: "2026-08-03T10:00:01.000Z",
            }),
          ]);

          await expect(readMerged(repository)).resolves.toEqual({
            one: { seconds: 10, fetchedAt: "2026-08-03T10:00:00.000Z" },
            two: { seconds: 20, fetchedAt: "2026-08-03T10:00:01.000Z" },
          });
        });

        it("lets the call queued later win for the same id", async () => {
          const repository = await factory();
          await Promise.all([
            repository.mergeRescueTimeObjectiveSecondsCache({
              weekStartDate: "2026-08-02",
              credentialFingerprint: "fp-a",
              values: { one: { seconds: 1, fetchedAt: "2026-08-03T10:00:00.000Z" } },
              fetchedAt: "2026-08-03T10:00:00.000Z",
            }),
            repository.mergeRescueTimeObjectiveSecondsCache({
              weekStartDate: "2026-08-02",
              credentialFingerprint: "fp-a",
              values: { one: { seconds: 2, fetchedAt: "2026-08-03T11:00:00.000Z" } },
              fetchedAt: "2026-08-03T11:00:00.000Z",
            }),
          ]);

          await expect(readMerged(repository)).resolves.toEqual({
            one: { seconds: 2, fetchedAt: "2026-08-03T11:00:00.000Z" },
          });
        });

        it("keeps the original fetchedAt of retained ids", async () => {
          const repository = await factory();
          await repository.mergeRescueTimeObjectiveSecondsCache({
            weekStartDate: "2026-08-02",
            credentialFingerprint: "fp-a",
            values: { one: { seconds: 10, fetchedAt: "2026-08-03T10:00:00.000Z" } },
            fetchedAt: "2026-08-03T10:00:00.000Z",
          });
          await repository.mergeRescueTimeObjectiveSecondsCache({
            weekStartDate: "2026-08-02",
            credentialFingerprint: "fp-a",
            values: { two: { seconds: 20, fetchedAt: "2026-08-05T10:00:00.000Z" } },
            fetchedAt: "2026-08-05T10:00:00.000Z",
          });

          const merged = await readMerged(repository);
          expect(merged.one.fetchedAt).toBe("2026-08-03T10:00:00.000Z");
          expect(merged.two.fetchedAt).toBe("2026-08-05T10:00:00.000Z");
          await expect(
            repository.getRescueTimeSnapshotCache("2026-08-02", "objective_seconds", "fp-a"),
          ).resolves.toMatchObject({ fetchedAt: "2026-08-05T10:00:00.000Z" });
        });

        it("replaces a corrupt existing payload instead of throwing", async () => {
          const repository = await factory();
          await repository.saveRescueTimeSnapshotCache(
            entry({ kind: "objective_seconds", payloadJson: "{not json" }),
          );

          await repository.mergeRescueTimeObjectiveSecondsCache({
            weekStartDate: "2026-08-02",
            credentialFingerprint: "fp-a",
            values: { one: { seconds: 10, fetchedAt: "2026-08-03T10:00:00.000Z" } },
            fetchedAt: "2026-08-03T10:00:00.000Z",
          });

          await expect(readMerged(repository)).resolves.toEqual({
            one: { seconds: 10, fetchedAt: "2026-08-03T10:00:00.000Z" },
          });
        });

        it("does not mix fingerprints", async () => {
          const repository = await factory();
          await repository.mergeRescueTimeObjectiveSecondsCache({
            weekStartDate: "2026-08-02",
            credentialFingerprint: "fp-a",
            values: { one: { seconds: 10, fetchedAt: "2026-08-03T10:00:00.000Z" } },
            fetchedAt: "2026-08-03T10:00:00.000Z",
          });

          await expect(readMerged(repository, "fp-b")).resolves.toBeNull();
        });
      });
    });

    describe("year commitments", () => {
      it("keeps what sits beside a principle answer, field by field", async () => {
        const repository = await factory();
        await repository.patchDailyEntry("2027-01-04", {
          principleChecks: { priereDuSoir: false },
          principleDetails: { priereDuSoir: { friction: ["fatigue"], resume: "demain" } },
        });
        await repository.patchDailyEntry("2027-01-04", {
          principleChecks: { priereDuMatin: "not_applicable" },
          principleDetails: { priereDuMatin: { reason: "voyage" } },
        });
        await expect(repository.getDailyEntry("2027-01-04")).resolves.toMatchObject({
          principleChecks: { priereDuSoir: false, priereDuMatin: null },
          principleDetails: {
            priereDuSoir: { friction: ["fatigue"], resume: "demain" },
            priereDuMatin: { notApplicable: true, reason: "voyage" },
          },
        });
      });

      it("stores one weekly commitment per responsibility, on the week's Sunday", async () => {
        const repository = await factory();
        await repository.patchWeeklyCommitment("2027-01-05", "client", {
          plannedHours: 2.5,
          promisedResult: "Livrer",
        });
        await repository.patchWeeklyCommitment("2027-01-05", "autre", {});
        const rows = await repository.listWeeklyCommitments("2027-01-09");
        expect(rows).toMatchObject([
          { lineId: "autre", weekStartDate: "2027-01-03", done: null, promisedResult: "" },
          { lineId: "client", plannedHours: 2.5, actualHours: null, done: null },
        ]);
        expect(rows[0].updatedAt).not.toBe("");
        await expect(repository.listWeeklyCommitments("2027-01-10")).resolves.toEqual([]);
      });

      it("writes over only the fields a week patch gives", async () => {
        const repository = await factory();
        await repository.patchWeeklyCommitment("2027-01-03", "client", {
          actualHours: 30,
          done: true,
        });
        const stored = await repository.patchWeeklyCommitment("2027-01-05", "client", {
          plannedHours: 2,
          blocker: "attente",
        });
        expect(stored).toMatchObject({
          weekStartDate: "2027-01-03",
          plannedHours: 2,
          actualHours: 30,
          done: true,
          blocker: "attente",
        });
        await expect(
          repository.patchWeeklyCommitment("2027-01-03", "client", { actualHours: 0, done: false }),
        ).resolves.toMatchObject({ plannedHours: 2, actualHours: 0, done: false });
      });

      it("never writes over a week row or a goal that is already there", async () => {
        const repository = await factory();
        await repository.patchWeeklyCommitment("2027-01-03", "client", { actualHours: 30 });
        const row = {
          ...(await repository.listWeeklyCommitments("2027-01-03"))[0],
          actualHours: null,
        };
        await expect(repository.createWeeklyCommitmentIfAbsent(row)).resolves.toBe(false);
        await expect(
          repository.createWeeklyCommitmentIfAbsent({ ...row, weekStartDate: "2027-01-12" }),
        ).resolves.toBe(true);
        await expect(repository.listWeeklyCommitments("2027-01-03")).resolves.toMatchObject([
          { actualHours: 30 },
        ]);
        await expect(repository.listWeeklyCommitments("2027-01-10")).resolves.toHaveLength(1);

        const goal = createEmptyAnnualGoal({
          id: "annual-goal:kept",
          title: "Le mien",
          dimension: "physique",
        });
        await expect(repository.createAnnualGoalIfAbsent(goal)).resolves.toBe(true);
        await expect(
          repository.createAnnualGoalIfAbsent({ ...goal, title: "Du fichier" }),
        ).resolves.toBe(false);
        await expect(repository.listAnnualGoals()).resolves.toMatchObject([{ title: "Le mien" }]);
      });

      it("keeps an answer and its not-applicable flag as one decision", async () => {
        const repository = await factory();
        const key = "priereDuSoir" as const;
        await repository.patchDailyEntry("2027-01-04", { principleChecks: { [key]: true } });
        await expect(
          repository.patchDailyEntry("2027-01-04", {
            principleChecks: { [key]: "not_applicable" },
          }),
        ).resolves.toMatchObject({
          principleChecks: { [key]: null },
          principleDetails: { [key]: { notApplicable: true } },
        });
        await repository.patchDailyEntry("2027-01-04", { principleChecks: { [key]: false } });
        const answered = await repository.getDailyEntry("2027-01-04");
        expect(answered?.principleChecks[key]).toBe(false);
        expect(answered?.principleDetails?.[key]?.notApplicable).toBeUndefined();
      });

      it("never lets an implied answer or a note replace a decision", async () => {
        const repository = await factory();
        const key = "retroJournalier" as const;
        await repository.patchDailyEntry("2027-01-04", {
          principleChecks: { [key]: "not_applicable" },
          principleDetails: { [key]: { reason: "voyage" } },
        });
        await repository.patchDailyEntry("2027-01-04", {
          principleChecksIfUnanswered: { [key]: true, priereDuSoir: true },
          principleDetails: { [key]: { resume: "demain" } },
        });
        await expect(repository.getDailyEntry("2027-01-04")).resolves.toMatchObject({
          principleChecks: { [key]: null, priereDuSoir: true },
          principleDetails: { [key]: { notApplicable: true, reason: "voyage", resume: "demain" } },
        });
      });

      it("hands out copies of what it stores", async () => {
        const repository = await factory();
        const saved = await repository.patchDailyEntry("2027-01-04", {
          principleChecks: { ecriture: false },
          principleDetails: { ecriture: { friction: ["fatigue"] } },
        });
        saved.principleDetails?.ecriture?.friction?.push("ajout");
        const read = await repository.getDailyEntry("2027-01-04");
        expect(read?.principleDetails?.ecriture?.friction).toEqual(["fatigue"]);
      });

      it("stores, lists by week and deletes AI trials", async () => {
        const repository = await factory();
        const trial = {
          id: "ai-trial:1",
          weekStartDate: "2027-01-03",
          category: "tests",
          estimatedMinutes: 60,
          handsOnMinutes: 75,
          interruptions: null,
          elapsedMinutes: null,
          passedReview: false,
          createdAt: "2027-01-04T12:00:00.000Z",
          updatedAt: "",
        };
        await repository.saveAiTrial(trial);
        await repository.saveAiTrial({ ...trial, passedReview: true });
        await expect(repository.listAiTrials("2026-12-13", "2027-01-03")).resolves.toMatchObject([
          { id: "ai-trial:1", handsOnMinutes: 75, interruptions: null, passedReview: true },
        ]);
        await expect(repository.listAiTrials("2027-01-10", "2027-01-31")).resolves.toEqual([]);
        await repository.deleteAiTrial("ai-trial:1");
        await expect(repository.listAiTrials("2027-01-03", "2027-01-03")).resolves.toEqual([]);
      });
    });

    describe("mid-week decisions", () => {
      const snapshot = (asOfDate = "2026-08-05"): MidWeekLaggingSnapshot => ({
        version: 1,
        asOfDate,
        completedDays: 3,
        signals: [
          {
            key: "metric:pomodoris",
            category: "metric",
            label: "Pomodoris",
            direction: "more",
            status: "lagging",
            actual: 8,
            expected: 24,
            weekTarget: 56,
            unit: "sessions",
            daysApplicable: 3,
            daysWithData: 3,
            hasFullCoverage: true,
          },
        ],
      });

      it("returns null on a miss", async () => {
        const repository = await factory();
        await expect(repository.getMidWeekDecisions("2026-08-02")).resolves.toBeNull();
      });

      it("round-trips with and without a snapshot, normalizing a Wednesday to its Sunday", async () => {
        const repository = await factory();
        await repository.saveMidWeekDecisions({
          weekStartDate: "2026-08-05",
          decisions: "Couper le téléphone",
          decidedOnDate: "2026-08-05",
          updatedAt: "2026-08-05T10:00:00.000Z",
        });
        await expect(repository.getMidWeekDecisions("2026-08-02")).resolves.toEqual({
          weekStartDate: "2026-08-02",
          decisions: "Couper le téléphone",
          decidedOnDate: "2026-08-05",
          laggingSnapshot: null,
          updatedAt: "2026-08-05T10:00:00.000Z",
        });

        await repository.saveMidWeekDecisions({
          weekStartDate: "2026-08-09",
          decisions: "Avec snapshot",
          decidedOnDate: "2026-08-12",
          updatedAt: "2026-08-12T10:00:00.000Z",
          laggingSnapshot: snapshot("2026-08-12"),
        });
        await expect(repository.getMidWeekDecisions("2026-08-11")).resolves.toMatchObject({
          weekStartDate: "2026-08-09",
          laggingSnapshot: snapshot("2026-08-12"),
        });
      });

      it("replaces text, dates, snapshot and updatedAt on an upsert with a snapshot", async () => {
        const repository = await factory();
        await repository.saveMidWeekDecisions({
          weekStartDate: "2026-08-02",
          decisions: "A",
          decidedOnDate: "2026-08-05",
          updatedAt: "2026-08-05T10:00:00.000Z",
          laggingSnapshot: snapshot("2026-08-05"),
        });
        await repository.saveMidWeekDecisions({
          weekStartDate: "2026-08-02",
          decisions: "B",
          decidedOnDate: "2026-08-06",
          updatedAt: "2026-08-06T10:00:00.000Z",
          laggingSnapshot: snapshot("2026-08-06"),
        });
        await expect(repository.getMidWeekDecisions("2026-08-02")).resolves.toEqual({
          weekStartDate: "2026-08-02",
          decisions: "B",
          decidedOnDate: "2026-08-06",
          laggingSnapshot: snapshot("2026-08-06"),
          updatedAt: "2026-08-06T10:00:00.000Z",
        });
      });

      it("keeps the stored snapshot on an upsert without one", async () => {
        const repository = await factory();
        await repository.saveMidWeekDecisions({
          weekStartDate: "2026-08-02",
          decisions: "A",
          decidedOnDate: "2026-08-05",
          updatedAt: "2026-08-05T10:00:00.000Z",
          laggingSnapshot: snapshot(),
        });
        await repository.saveMidWeekDecisions({
          weekStartDate: "2026-08-02",
          decisions: "B",
          decidedOnDate: "2026-08-07",
          updatedAt: "2026-08-07T10:00:00.000Z",
        });
        await expect(repository.getMidWeekDecisions("2026-08-02")).resolves.toEqual({
          weekStartDate: "2026-08-02",
          decisions: "B",
          decidedOnDate: "2026-08-07",
          laggingSnapshot: snapshot(),
          updatedAt: "2026-08-07T10:00:00.000Z",
        });
      });
    });

    describe("finance", () => {
      const person = (overrides: Partial<FinancePerson> = {}): FinancePerson => ({
        id: "",
        displayName: "Alex",
        color: null,
        archived: false,
        createdAt: "",
        updatedAt: "",
        ...overrides,
      });

      const account = (overrides: Partial<FinanceAccount> = {}): FinanceAccount => ({
        id: "",
        name: "Compte chèques",
        institution: null,
        type: "checking",
        currency: "CAD",
        ownerPersonId: null,
        ownership: "individual",
        onBudget: true,
        closed: false,
        openingBalanceMinor: 0,
        currentBalanceMinor: null,
        balanceAsOf: null,
        externalKey: null,
        notes: null,
        sortOrder: 0,
        createdAt: "",
        updatedAt: "",
        ...overrides,
      });

      const buildFinanceTransaction = (
        overrides: Partial<FinanceTransaction> = {},
      ): FinanceTransaction => ({
        id: "",
        accountId: "account-1",
        postedDate: "2026-04-01",
        amountMinor: -1234,
        currency: "CAD",
        descriptionRaw: "IGA MONTREAL",
        descriptionOriginal: null,
        merchantKey: "IGA MONTREAL",
        merchantDisplay: null,
        categoryId: "fincat:non-categorise",
        categorySource: "default",
        categoryConfidence: null,
        categorizedAt: null,
        personId: null,
        notes: null,
        labelsJson: null,
        pending: false,
        isTransfer: false,
        transferGroupId: null,
        excludedFromBudget: false,
        excludedFromReports: false,
        hasSplits: false,
        importBatchId: null,
        dedupeHash: `dedupe-${overrides.id ?? Math.random()}`,
        sourceRowJson: null,
        createdAt: "",
        updatedAt: "",
        ...overrides,
      });

      const importRow = (overrides: Partial<FinanceImportRow> = {}): FinanceImportRow => ({
        accountId: "account-1",
        postedDate: "2026-04-01",
        amountMinor: -1234,
        currency: "CAD",
        descriptionRaw: "IGA MONTREAL",
        descriptionOriginal: null,
        merchantKey: "IGA MONTREAL",
        categoryHint: null,
        personId: null,
        notes: null,
        labelsJson: null,
        sourceRowJson: null,
        ...overrides,
      });

      it("creates a person and an account", async () => {
        const repository = await factory();
        const savedPerson = await repository.saveFinancePerson(person());
        const savedAccount = await repository.saveFinanceAccount(
          account({ ownerPersonId: savedPerson.id }),
        );

        await expect(repository.listFinancePeople()).resolves.toEqual([
          expect.objectContaining({ id: savedPerson.id, displayName: "Alex" }),
        ]);
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: savedAccount.id, ownerPersonId: savedPerson.id }),
        ]);
      });

      it("persists a per-account update cadence and clears it back to the default", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceAccount(account({ updateCadenceDays: 14 }));
        expect(saved.updateCadenceDays).toBe(14);
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, updateCadenceDays: 14 }),
        ]);

        await repository.saveFinanceAccount({ ...saved, updateCadenceDays: null });
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, updateCadenceDays: null }),
        ]);

        const plain = await repository.saveFinanceAccount(account({ id: "account-plain" }));
        expect(plain.updateCadenceDays ?? null).toBeNull();
      });

      it("keeps the stored update cadence when a save omits it", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceAccount(account({ updateCadenceDays: 21 }));
        const { updateCadenceDays: _omitted, ...withoutCadence } = saved;
        await repository.saveFinanceAccount({ ...withoutCadence, name: "Renommé" });
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, name: "Renommé", updateCadenceDays: 21 }),
        ]);
      });

      it("persists the manual verification day, keeps it when a save omits it, and clears it with null", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceAccount(
          account({ lastVerifiedOn: "2026-10-12" }),
        );
        expect(saved.lastVerifiedOn).toBe("2026-10-12");

        const { lastVerifiedOn: _omitted, ...withoutVerified } = saved;
        await repository.saveFinanceAccount({ ...withoutVerified, name: "Renommé" });
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, name: "Renommé", lastVerifiedOn: "2026-10-12" }),
        ]);

        await repository.saveFinanceAccount({ ...saved, lastVerifiedOn: null });
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, lastVerifiedOn: null }),
        ]);

        const plain = await repository.saveFinanceAccount(account({ id: "account-plain" }));
        expect(plain.lastVerifiedOn ?? null).toBeNull();
      });

      it("persists a credit payment due day and minimum, and clears them with explicit nulls", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceAccount(
          account({ type: "credit_card", paymentDueDay: 15, minimumPaymentMinor: 4_500 }),
        );
        expect(saved).toMatchObject({ paymentDueDay: 15, minimumPaymentMinor: 4_500 });
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, paymentDueDay: 15, minimumPaymentMinor: 4_500 }),
        ]);

        await repository.saveFinanceAccount({
          ...saved,
          paymentDueDay: null,
          minimumPaymentMinor: null,
        });
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, paymentDueDay: null, minimumPaymentMinor: null }),
        ]);

        const plain = await repository.saveFinanceAccount(account({ id: "account-plain" }));
        expect(plain.paymentDueDay ?? null).toBeNull();
        expect(plain.minimumPaymentMinor ?? null).toBeNull();
      });

      it("keeps the stored payment due day and minimum when a save omits them", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceAccount(
          account({ type: "line_of_credit", paymentDueDay: 28, minimumPaymentMinor: 2_000 }),
        );
        const { paymentDueDay: _day, minimumPaymentMinor: _minimum, ...withoutPayment } = saved;
        await repository.saveFinanceAccount({ ...withoutPayment, name: "Renommé" });
        await expect(repository.listFinanceAccounts()).resolves.toEqual([
          expect.objectContaining({
            id: saved.id,
            name: "Renommé",
            paymentDueDay: 28,
            minimumPaymentMinor: 2_000,
          }),
        ]);
      });

      it("returns the newest transaction date per account in one read", async () => {
        const repository = await factory();
        const first = await repository.saveFinanceAccount(account({ id: "account-a" }));
        const second = await repository.saveFinanceAccount(account({ id: "account-b" }));
        await repository.saveFinanceAccount(account({ id: "account-empty" }));
        await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-a-old",
            accountId: first.id,
            postedDate: "2026-09-01",
          }),
        );
        await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-a-new",
            accountId: first.id,
            postedDate: "2026-10-05",
          }),
        );
        await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-b", accountId: second.id, postedDate: "2026-08-15" }),
        );

        await expect(repository.listFinanceLatestTransactionDates()).resolves.toEqual({
          "account-a": "2026-10-05",
          "account-b": "2026-08-15",
        });
      });

      it("excludes closed accounts by default and includes them when asked", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceAccount(account());
        await repository.closeFinanceAccount(saved.id);

        await expect(repository.listFinanceAccounts()).resolves.toEqual([]);
        await expect(repository.listFinanceAccounts({ includeClosed: true })).resolves.toEqual([
          expect.objectContaining({ id: saved.id, closed: true }),
        ]);
      });

      it("lists the three system categories without seeding", async () => {
        const repository = await factory();
        const categories = await repository.listFinanceCategories();
        expect(categories.map((category) => category.id)).toEqual(
          expect.arrayContaining(["fincat:non-categorise", "fincat:transfert", "fincat:split"]),
        );
      });

      it("seeds the default category taxonomy idempotently", async () => {
        const repository = await factory();
        const firstPass = await repository.seedFinanceDefaultCategories();
        const secondPass = await repository.seedFinanceDefaultCategories();

        expect(firstPass).toBeGreaterThan(0);
        expect(secondPass).toBe(0);
        await expect(repository.listFinanceCategories()).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: "fincat:alimentation" }),
            expect.objectContaining({ id: "fincat:alimentation.epicerie" }),
          ]),
        );
      });

      it("archives a category and reassigns its transactions", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.seedFinanceDefaultCategories();
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ categoryId: "fincat:alimentation.epicerie" }),
        );

        const reassigned = await repository.archiveFinanceCategory(
          "fincat:alimentation.epicerie",
          "fincat:non-categorise",
        );

        expect(reassigned).toBe(1);
        await expect(repository.getFinanceTransaction(txn.id)).resolves.toMatchObject({
          categoryId: "fincat:non-categorise",
        });
        const categories = await repository.listFinanceCategories(true);
        expect(
          categories.find((category) => category.id === "fincat:alimentation.epicerie")?.archived,
        ).toBe(true);
      });

      it("archiving a category carries its budget, recurring series and pending suggestions to the target", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.seedFinanceDefaultCategories();
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());
        await repository.setFinanceBudgetAssignment(
          "2026-04",
          "fincat:alimentation.epicerie",
          10_000,
        );
        await repository.setFinanceBudgetAssignment(
          "2026-04",
          "fincat:alimentation.restaurants",
          2_500,
        );
        await repository.saveFinanceRecurringSeries({
          id: "series-1",
          merchantKey: "NETFLIX",
          accountId: "account-1",
          categoryId: "fincat:alimentation.epicerie",
          cadence: "monthly",
          expectedAmountMinor: -1_000,
          amountToleranceMinor: 100,
          dayOfMonth: 12,
          lastSeenDate: "2026-03-12",
          nextExpectedDate: "2026-04-12",
          occurrenceCount: 3,
          status: "active",
          confirmedByUser: true,
          createdAt: "2026-03-01T00:00:00.000Z",
          updatedAt: "2026-03-01T00:00:00.000Z",
        });
        const [suggestion] = await repository.saveFinanceCategorySuggestions([
          {
            id: "",
            transactionId: txn.id,
            merchantKey: txn.merchantKey,
            suggestedCategoryId: "fincat:alimentation.epicerie",
            confidence: 0.6,
            origin: "seed",
            rationale: null,
            model: null,
            promptVersion: null,
            status: "pending",
            decidedAt: null,
            createdAt: "",
          },
        ]);

        await repository.archiveFinanceCategory(
          "fincat:alimentation.epicerie",
          "fincat:alimentation.restaurants",
        );

        const state = await repository.computeFinanceBudgetState("2026-04", "CAD");
        const assigned = (id: string) =>
          state.categories.find((entry) => entry.categoryId === id)?.assignedMinor ?? 0;
        expect(assigned("fincat:alimentation.epicerie")).toBe(0);
        expect(assigned("fincat:alimentation.restaurants")).toBe(12_500);
        await expect(repository.listFinanceRecurringSeries()).resolves.toEqual([
          expect.objectContaining({
            id: "series-1",
            categoryId: "fincat:alimentation.restaurants",
          }),
        ]);
        await expect(repository.listFinanceCategorySuggestions("pending")).resolves.toEqual([
          expect.objectContaining({
            id: suggestion.id,
            suggestedCategoryId: "fincat:alimentation.restaurants",
          }),
        ]);
      });

      it("archiving into Non catégorisé dismisses pending suggestions of that category", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.seedFinanceDefaultCategories();
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());
        await repository.saveFinanceCategorySuggestions([
          {
            id: "",
            transactionId: txn.id,
            merchantKey: txn.merchantKey,
            suggestedCategoryId: "fincat:alimentation.epicerie",
            confidence: 0.6,
            origin: "seed",
            rationale: null,
            model: null,
            promptVersion: null,
            status: "pending",
            decidedAt: null,
            createdAt: "",
          },
        ]);

        await repository.archiveFinanceCategory(
          "fincat:alimentation.epicerie",
          "fincat:non-categorise",
        );

        await expect(repository.listFinanceCategorySuggestions("pending")).resolves.toEqual([]);
      });

      it("refuses to accept a suggestion for an archived category", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.seedFinanceDefaultCategories();
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());
        const [suggestion] = await repository.saveFinanceCategorySuggestions([
          {
            id: "",
            transactionId: txn.id,
            merchantKey: txn.merchantKey,
            suggestedCategoryId: "fincat:alimentation.restaurants",
            confidence: 0.6,
            origin: "seed",
            rationale: null,
            model: null,
            promptVersion: null,
            status: "pending",
            decidedAt: null,
            createdAt: "",
          },
        ]);
        await repository.archiveFinanceCategory(
          "fincat:alimentation.restaurants",
          "fincat:non-categorise",
        );
        // Re-create the pending state a stale screen could still hold.
        await repository.saveFinanceCategorySuggestions([{ ...suggestion, status: "pending" }]);

        await expect(
          repository.decideFinanceCategorySuggestion(suggestion.id, { status: "accepted" }),
        ).rejects.toThrow(/archived/);
        await expect(repository.getFinanceTransaction(txn.id)).resolves.toMatchObject({
          categoryId: "fincat:non-categorise",
        });
      });

      it("does not seed-suggest an archived category on later imports", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.seedFinanceDefaultCategories();
        await repository.archiveFinanceCategory(
          "fincat:alimentation.epicerie",
          "fincat:non-categorise",
        );

        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "metro.csv",
          fileHash: "hash-metro",
          rows: [importRow({ descriptionRaw: "METRO PLUS", merchantKey: "METRO PLUS" })],
        });

        await expect(repository.listFinanceCategorySuggestions("pending")).resolves.toEqual([]);
      });

      it("saves and deletes a rule", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceRule({
          id: "",
          name: "Loyer",
          priority: 0,
          enabled: true,
          matcher: { descriptionContains: "LOYER" },
          actions: { categoryId: "fincat:logement.loyer-hypotheque" },
          createdAt: "",
          updatedAt: "",
          lastAppliedAt: null,
          appliedCount: 0,
        });

        await expect(repository.listFinanceRules()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, name: "Loyer" }),
        ]);

        await repository.deleteFinanceRule(saved.id);
        await expect(repository.listFinanceRules()).resolves.toEqual([]);
      });

      it("round-trips merchant memory and forgets an entry", async () => {
        const repository = await factory();
        const entry = {
          merchantKey: "IGA MONTREAL",
          accountId: "account-1",
          sign: -1 as const,
          categoryId: "fincat:alimentation.epicerie",
          hitCount: 1,
          correctionCount: 0,
          confidence: 0.6,
          source: "user_correction" as const,
          lastAppliedAt: null,
          createdAt: "2026-04-01T00:00:00.000Z",
          updatedAt: "2026-04-01T00:00:00.000Z",
        };
        await repository.upsertFinanceMerchantMemory(entry);

        await expect(
          repository.listFinanceMerchantMemory({ merchantKey: "IGA MONTREAL" }),
        ).resolves.toEqual([entry]);

        await repository.forgetFinanceMerchantMemory("IGA MONTREAL", "account-1", -1);
        await expect(
          repository.listFinanceMerchantMemory({ merchantKey: "IGA MONTREAL" }),
        ).resolves.toEqual([]);
      });

      it("saves a transaction, lists/counts it by filter, and fetches it by id", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ postedDate: "2026-04-05" }),
        );

        await expect(repository.getFinanceTransaction(txn.id)).resolves.toMatchObject({
          id: txn.id,
        });
        await expect(
          repository.listFinanceTransactions({ dateFrom: "2026-04-01", dateTo: "2026-04-30" }),
        ).resolves.toEqual([expect.objectContaining({ id: txn.id })]);
        await expect(
          repository.countFinanceTransactions({ dateFrom: "2026-04-01", dateTo: "2026-04-30" }),
        ).resolves.toBe(1);
        await expect(
          repository.listFinanceTransactions({ dateFrom: "2026-05-01" }),
        ).resolves.toEqual([]);
      });

      it("setFinanceTransactionCategory sets category_source to user and learns merchant memory", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());

        const result = await repository.setFinanceTransactionCategory({
          transactionId: txn.id,
          categoryId: "fincat:alimentation.epicerie",
          scope: "this",
        });

        expect(result.updated).toBe(1);
        expect(result.memory).toMatchObject({
          merchantKey: txn.merchantKey,
          accountId: "account-1",
          categoryId: "fincat:alimentation.epicerie",
          hitCount: 1,
        });
        await expect(repository.getFinanceTransaction(txn.id)).resolves.toMatchObject({
          categoryId: "fincat:alimentation.epicerie",
          categorySource: "user",
        });
      });

      it("setFinanceTransactionCategory rejects an empty categoryId", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());

        await expect(
          repository.setFinanceTransactionCategory({
            transactionId: txn.id,
            categoryId: "",
            scope: "this",
          }),
        ).rejects.toThrow();
      });

      it("setFinanceTransactionCategory with all_matching recategorizes other non-user rows for the same merchant, never a user-set one", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const first = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-1", merchantKey: "NETFLIX" }),
        );
        const second = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-2", merchantKey: "NETFLIX" }),
        );
        const userSet = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-3",
            merchantKey: "NETFLIX",
            categoryId: "fincat:logement.entretien",
            categorySource: "user",
          }),
        );

        const result = await repository.setFinanceTransactionCategory({
          transactionId: first.id,
          categoryId: "fincat:loisirs.abonnements",
          scope: "all_matching",
        });

        expect(result.updated).toBe(2);
        expect(result.backfill).toEqual([
          expect.objectContaining({
            transactionId: second.id,
            categoryId: "fincat:non-categorise",
            categorySource: "default",
          }),
        ]);
        await expect(repository.getFinanceTransaction(second.id)).resolves.toMatchObject({
          categoryId: "fincat:loisirs.abonnements",
        });
        await expect(repository.getFinanceTransaction(userSet.id)).resolves.toMatchObject({
          categoryId: "fincat:logement.entretien",
          categorySource: "user",
        });

        const reverted = await repository.revertFinanceCategoryBackfill(result.backfill);
        expect(reverted).toBe(1);
        await expect(repository.getFinanceTransaction(second.id)).resolves.toMatchObject({
          categoryId: "fincat:non-categorise",
          categorySource: "default",
        });
      });

      it("revertFinanceCategoryBackfill skips a row the user has since re-categorized or that moved on again", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const first = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-1", merchantKey: "NETFLIX" }),
        );
        const second = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-2", merchantKey: "NETFLIX" }),
        );
        const third = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-3", merchantKey: "NETFLIX" }),
        );

        const result = await repository.setFinanceTransactionCategory({
          transactionId: first.id,
          categoryId: "fincat:loisirs.abonnements",
          scope: "all_matching",
        });
        expect(result.updated).toBe(3);
        expect(result.backfill).toHaveLength(2);

        // The user manually re-categorizes `second` after the bulk edit —
        // the undo must not clobber that intentional edit.
        await repository.setFinanceTransactionCategory({
          transactionId: second.id,
          categoryId: "fincat:alimentation.restaurants",
          scope: "this",
        });
        // A later, unrelated automatic reclassification (e.g. a new rule
        // match) moves `third` off the bulk-applied category without ever
        // marking it `user` — the undo must not clobber that either.
        const thirdBeforeUndo = await repository.getFinanceTransaction(third.id);
        await repository.saveFinanceTransaction({
          ...thirdBeforeUndo!,
          categoryId: "fincat:transport.essence",
          categorySource: "rule",
        });

        const reverted = await repository.revertFinanceCategoryBackfill(result.backfill);
        expect(reverted).toBe(0);
        await expect(repository.getFinanceTransaction(second.id)).resolves.toMatchObject({
          categoryId: "fincat:alimentation.restaurants",
          categorySource: "user",
        });
        await expect(repository.getFinanceTransaction(third.id)).resolves.toMatchObject({
          categoryId: "fincat:transport.essence",
        });
      });

      it("bulk-updates transactions and splits one with a sum invariant", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const a = await repository.saveFinanceTransaction(buildFinanceTransaction({ id: "txn-a" }));
        const b = await repository.saveFinanceTransaction(buildFinanceTransaction({ id: "txn-b" }));

        const updated = await repository.bulkUpdateFinanceTransactions([a.id, b.id], {
          excludedFromReports: true,
        });
        expect(updated).toBe(2);
        await expect(repository.getFinanceTransaction(a.id)).resolves.toMatchObject({
          excludedFromReports: true,
        });

        const withSplits = await repository.saveFinanceTransactionSplits(a.id, [
          {
            id: "",
            transactionId: a.id,
            amountMinor: -700,
            categoryId: "fincat:alimentation.epicerie",
            notes: null,
            sortOrder: 0,
            createdAt: "",
          },
          {
            id: "",
            transactionId: a.id,
            amountMinor: -534,
            categoryId: "fincat:transport.essence",
            notes: null,
            sortOrder: 1,
            createdAt: "",
          },
        ]);
        expect(withSplits.hasSplits).toBe(true);
        expect(withSplits.categoryId).toBe("fincat:split");

        const splits = await repository.listFinanceTransactionSplits(a.id);
        expect(splits).toHaveLength(2);
        expect(splits.reduce((sum, split) => sum + split.amountMinor, 0)).toBe(a.amountMinor);
      });

      it("imports transactions, dedupes a verbatim re-import, and detects a transfer across accounts", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-checking", onBudget: true }));
        await repository.saveFinanceAccount(
          account({ id: "account-savings", name: "Épargne", onBudget: true }),
        );

        const rows = [
          importRow({
            accountId: "account-checking",
            amountMinor: -5000,
            descriptionRaw: "VIREMENT EPARGNE",
          }),
          importRow({
            accountId: "account-savings",
            amountMinor: 5000,
            descriptionRaw: "VIREMENT EPARGNE",
            merchantKey: "VIREMENT EPARGNE",
          }),
        ];

        const summary = await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-1",
          rows,
        });

        expect(summary.imported).toBe(2);
        expect(summary.duplicates).toBe(0);
        expect(summary.transfersDetected).toBe(1);

        const transactions = await repository.listFinanceTransactions({});
        expect(transactions.every((txn) => txn.isTransfer)).toBe(true);
        expect(transactions.every((txn) => txn.categoryId === "fincat:transfert")).toBe(true);

        const reimportSummary = await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-1",
          rows,
        });

        expect(reimportSummary.imported).toBe(0);
        expect(reimportSummary.duplicates).toBe(2);
        await expect(repository.countFinanceTransactions({})).resolves.toBe(2);
      });

      it("never relabels a pre-existing user-categorized row that contains a transfer keyword", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-checking" }));

        const userRow = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-user-mortgage",
            accountId: "account-checking",
            amountMinor: -150000,
            descriptionRaw: "VIREMENT HYPOTHEQUE",
            merchantKey: "VIREMENT HYPOTHEQUE",
            categoryId: "fincat:logement.loyer-hypotheque",
            categorySource: "user",
          }),
        );

        await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "unrelated.csv",
          fileHash: "hash-unrelated",
          rows: [
            importRow({
              accountId: "account-checking",
              amountMinor: -999,
              descriptionRaw: "EPICERIE METRO",
              merchantKey: "EPICERIE METRO",
            }),
          ],
        });

        await expect(repository.getFinanceTransaction(userRow.id)).resolves.toMatchObject({
          categoryId: "fincat:logement.loyer-hypotheque",
          categorySource: "user",
          isTransfer: false,
        });
      });

      it("applies the imported category hint when it names an existing category", async () => {
        const repository = await factory();
        await repository.seedFinanceDefaultCategories();
        await repository.saveFinanceAccount(account({ id: "account-checking" }));

        await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "hints.csv",
          fileHash: "hash-hints",
          rows: [
            importRow({
              accountId: "account-checking",
              amountMinor: -4500,
              descriptionRaw: "ACHAT QUELCONQUE",
              merchantKey: "ACHAT QUELCONQUE",
              categoryHint: "epicerie",
            }),
            importRow({
              accountId: "account-checking",
              amountMinor: -900,
              descriptionRaw: "AUTRE ACHAT",
              merchantKey: "AUTRE ACHAT",
              categoryHint: "Categorie inconnue",
            }),
          ],
        });

        const transactions = await repository.listFinanceTransactions({});
        expect(transactions.find((t) => t.descriptionRaw === "ACHAT QUELCONQUE")).toMatchObject({
          categoryId: "fincat:alimentation.epicerie",
          categorySource: "rule",
        });
        expect(transactions.find((t) => t.descriptionRaw === "AUTRE ACHAT")).toMatchObject({
          categoryId: "fincat:non-categorise",
          categorySource: "default",
        });
      });

      it("never pairs a pre-existing user-categorized row as the mirror-amount leg of an imported transfer", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-checking" }));
        await repository.saveFinanceAccount(account({ id: "account-savings", name: "Épargne" }));

        const userRow = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-user-savings",
            accountId: "account-savings",
            amountMinor: 5000,
            descriptionRaw: "COTISATION EPARGNE",
            merchantKey: "COTISATION EPARGNE",
            categoryId: "fincat:revenu.autre",
            categorySource: "user",
          }),
        );

        await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-mirror",
          rows: [
            importRow({
              accountId: "account-checking",
              amountMinor: -5000,
              descriptionRaw: "COTISATION EPARGNE",
              merchantKey: "COTISATION EPARGNE",
            }),
          ],
        });

        // The user row can never be the mirror-amount leg of this transfer: it is excluded
        // from the candidate set entirely, so the imported leg is left unpaired rather than
        // matched to it.
        await expect(repository.getFinanceTransaction(userRow.id)).resolves.toMatchObject({
          categoryId: "fincat:revenu.autre",
          categorySource: "user",
          isTransfer: false,
          transferGroupId: null,
        });
        const [imported] = await repository.listFinanceTransactions({
          accountIds: ["account-checking"],
        });
        expect(imported.isTransfer).toBe(false);
        expect(imported.transferGroupId).toBeNull();
      });

      it("includes a manually entered row (null importBatchId) in near-duplicate review", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-checking" }));

        await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-manual",
            accountId: "account-checking",
            postedDate: "2026-04-01",
            amountMinor: -4321,
            descriptionRaw: "RESTAURANT LE BISTRO",
            merchantKey: "RESTAURANT LE BISTRO",
            importBatchId: null,
          }),
        );

        const summary = await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "near-dup.csv",
          fileHash: "hash-near-dup",
          rows: [
            importRow({
              accountId: "account-checking",
              postedDate: "2026-04-02",
              amountMinor: -4321,
              descriptionRaw: "RESTAURANT LE BISTRO MONTREAL",
              merchantKey: "RESTAURANT LE BISTRO MONTREAL",
            }),
          ],
        });

        expect(summary.nearDuplicates).toEqual([
          expect.objectContaining({ existingTransactionId: "txn-manual" }),
        ]);
      });

      it("undoFinanceImportBatch removes only the batch's non-user-categorized rows and reports the rest", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));

        const summary = await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-undo",
          rows: [
            importRow({ accountId: "account-1", descriptionRaw: "IGA", merchantKey: "IGA" }),
            importRow({
              accountId: "account-1",
              descriptionRaw: "ESSO",
              merchantKey: "ESSO",
              amountMinor: -4200,
            }),
          ],
        });

        const [first] = await repository.listFinanceTransactions({});
        await repository.setFinanceTransactionCategory({
          transactionId: first.id,
          categoryId: "fincat:alimentation.epicerie",
          scope: "this",
        });

        const result = await repository.undoFinanceImportBatch(summary.batchId);

        expect(result.deleted).toBe(1);
        expect(result.refusedUserCategorized).toBe(1);
        await expect(repository.countFinanceTransactions({})).resolves.toBe(1);
      });

      it("skips imported rows dated before the account's opening balance date and reports them", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(
          account({ id: "account-1", name: "Chèques", balanceAsOf: "2026-03-01" }),
        );
        await repository.saveFinanceAccount(account({ id: "account-2", name: "Sans date" }));

        const summary = await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-opening-date",
          rows: [
            importRow({ postedDate: "2026-02-15", descriptionRaw: "OLD", merchantKey: "OLD" }),
            importRow({ postedDate: "2026-03-01", descriptionRaw: "EDGE", merchantKey: "EDGE" }),
            importRow({ postedDate: "2026-04-01", descriptionRaw: "NEW", merchantKey: "NEW" }),
            importRow({
              accountId: "account-2",
              postedDate: "2000-01-01",
              descriptionRaw: "ANCIENT",
              merchantKey: "ANCIENT",
            }),
          ],
        });

        expect(summary.imported).toBe(3);
        expect(summary.skipped).toBe(1);
        expect(summary.rowCount).toBe(4);
        expect(summary.warnings.join("\n")).toContain(
          "before its opening balance date (2026-03-01)",
        );

        const stored = await repository.listFinanceTransactions({});
        expect(stored.map((txn) => txn.descriptionRaw).sort()).toEqual(["ANCIENT", "EDGE", "NEW"]);

        const [batch] = await repository.listFinanceImportBatches(1);
        expect(batch.skippedCount).toBe(1);
        expect(batch.importedCount).toBe(3);
      });

      it("deleteFinanceTransactionsBeforeOpeningDate removes only rows before the date, so the balance matches", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(
          account({ id: "account-1", openingBalanceMinor: 100_000, balanceAsOf: "2026-03-01" }),
        );
        await repository.saveFinanceAccount(
          account({ id: "account-2", openingBalanceMinor: 0, balanceAsOf: "2026-03-01" }),
        );
        for (const [id, postedDate, amountMinor, categorySource, accountId] of [
          ["txn-old", "2026-02-10", -500, "default", "account-1"],
          ["txn-old-user", "2026-02-11", -700, "user", "account-1"],
          ["txn-edge", "2026-03-01", -200, "default", "account-1"],
          ["txn-new", "2026-04-01", -100, "default", "account-1"],
          ["txn-other-account", "2026-02-10", -900, "default", "account-2"],
        ] as const) {
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id,
              accountId,
              postedDate,
              amountMinor,
              categorySource,
              categoryId:
                categorySource === "user"
                  ? "fincat:alimentation.epicerie"
                  : "fincat:non-categorise",
            }),
          );
        }

        const result = await repository.deleteFinanceTransactionsBeforeOpeningDate("account-1");

        expect(result).toEqual({ openingDate: "2026-03-01", deleted: 2, userCategorized: 1 });
        const remaining = await repository.listFinanceTransactions({});
        expect(remaining.map((txn) => txn.id).sort()).toEqual([
          "txn-edge",
          "txn-new",
          "txn-other-account",
        ]);
        // opening balance + the rows on or after the opening date.
        const remainingForAccount = remaining.filter((txn) => txn.accountId === "account-1");
        expect(remainingForAccount.reduce((sum, txn) => sum + txn.amountMinor, 100_000)).toBe(
          99_700,
        );

        const again = await repository.deleteFinanceTransactionsBeforeOpeningDate("account-1");
        expect(again).toEqual({ openingDate: "2026-03-01", deleted: 0, userCategorized: 0 });
      });

      it("deleteFinanceTransactionsBeforeOpeningDate is a no-op without an opening date and rejects an unknown account", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-1",
            accountId: "account-1",
            postedDate: "2000-01-01",
          }),
        );

        await expect(
          repository.deleteFinanceTransactionsBeforeOpeningDate("account-1"),
        ).resolves.toEqual({ openingDate: null, deleted: 0, userCategorized: 0 });
        await expect(repository.countFinanceTransactions({})).resolves.toBe(1);
        await expect(
          repository.deleteFinanceTransactionsBeforeOpeningDate("missing"),
        ).rejects.toThrow(/not found/);
      });

      it("exempts a statement-anchored account from the opening date at import and cleanup", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(
          account({ id: "account-1", openingBalanceMinor: 0, balanceAsOf: "2026-03-01" }),
        );
        await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-feb",
            accountId: "account-1",
            postedDate: "2026-02-10",
            amountMinor: -500,
          }),
        );
        const applied = await repository.applyFinanceStatementBalance({
          accountId: "account-1",
          statementDate: "2026-03-31",
          balanceMinor: 200_000,
        });
        // The statement date keeps its meaning: balance on 2026-03-31 is exactly the statement.
        expect(applied.account.balanceAsOf).toBe("2026-03-01");
        expect(applied.derivedBalanceMinor).toBe(200_000);

        // Cleanup is a no-op: the February row is valid history, and removing it would not move
        // the balance (the anchor re-bases the opening balance) but would destroy the row.
        await expect(
          repository.deleteFinanceTransactionsBeforeOpeningDate("account-1"),
        ).resolves.toEqual({ openingDate: null, deleted: 0, userCategorized: 0 });
        await expect(repository.countFinanceTransactions({})).resolves.toBe(1);

        // Import keeps an older row too.
        const summary = await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-anchored",
          rows: [
            importRow({ postedDate: "2026-01-15", descriptionRaw: "JAN", merchantKey: "JAN" }),
          ],
        });
        expect(summary.imported).toBe(1);
        expect(summary.skipped).toBe(0);

        // Editing the opening balance by hand drops the anchor; the date applies again.
        const [saved] = await repository.listFinanceAccounts({ includeClosed: true });
        await repository.saveFinanceAccount({ ...saved, openingBalanceMinor: 5_000 });
        await expect(
          repository.deleteFinanceTransactionsBeforeOpeningDate("account-1"),
        ).resolves.toEqual({ openingDate: "2026-03-01", deleted: 2, userCategorized: 0 });
      });

      it("keeps the surviving leg of an internal transfer a transfer when its partner is cleaned up", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-checking", onBudget: true }));
        await repository.saveFinanceAccount(
          account({ id: "account-savings", name: "Épargne", onBudget: true }),
        );
        // A debit on Feb 28 pairs with a credit on Mar 1.
        await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-transfer",
          rows: [
            importRow({
              accountId: "account-checking",
              postedDate: "2026-02-28",
              amountMinor: -50_000,
              descriptionRaw: "VIREMENT EPARGNE",
              merchantKey: "VIREMENT EPARGNE",
            }),
            importRow({
              accountId: "account-savings",
              postedDate: "2026-03-01",
              amountMinor: 50_000,
              descriptionRaw: "VIREMENT EPARGNE",
              merchantKey: "VIREMENT EPARGNE",
            }),
          ],
        });
        const before = await repository.listFinanceTransactions({});
        expect(before.every((txn) => txn.isTransfer && txn.transferGroupId !== null)).toBe(true);

        // Only the checking account gets an opening date, so only its leg is stale.
        const [checking] = (await repository.listFinanceAccounts({ includeClosed: true })).filter(
          (item) => item.id === "account-checking",
        );
        await repository.saveFinanceAccount({ ...checking, balanceAsOf: "2026-03-01" });

        const result =
          await repository.deleteFinanceTransactionsBeforeOpeningDate("account-checking");
        expect(result.deleted).toBe(1);

        const [survivor] = await repository.listFinanceTransactions({});
        expect(survivor.accountId).toBe("account-savings");
        // Still an internal transfer: excluded from the budget, not income, group link detached.
        expect(survivor.isTransfer).toBe(true);
        expect(survivor.categoryId).toBe("fincat:transfert");
        expect(survivor.excludedFromBudget).toBe(true);
        expect(survivor.transferGroupId).toBeNull();
      });

      const buildSplit = (
        transactionId: string,
        amountMinor: number,
        overrides: Partial<FinanceTransactionSplit> = {},
      ): FinanceTransactionSplit => ({
        id: "",
        transactionId,
        amountMinor,
        categoryId: "fincat:alimentation.epicerie",
        notes: null,
        sortOrder: 0,
        createdAt: "",
        ...overrides,
      });

      it("rejects splits that do not sum to the parent amount and keeps the old allocation", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-split", amountMinor: -5000 }),
        );
        await repository.saveFinanceTransactionSplits(txn.id, [
          buildSplit(txn.id, -2000),
          buildSplit(txn.id, -3000),
        ]);

        await expect(
          repository.saveFinanceTransactionSplits(txn.id, [buildSplit(txn.id, -1000)]),
        ).rejects.toThrow();
        const splits = await repository.listFinanceTransactionSplits(txn.id);
        expect(splits.map((split) => split.amountMinor)).toEqual([-2000, -3000]);
      });

      it("keeps the previous splits when a replacement fails midway", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-split", amountMinor: -1000 }),
        );
        await repository.saveFinanceTransactionSplits(txn.id, [
          buildSplit(txn.id, -1000, { id: "split-dup" }),
        ]);

        await expect(
          repository.saveFinanceTransactionSplits(txn.id, [
            buildSplit(txn.id, -500, { id: "split-dup" }),
            buildSplit(txn.id, -500, { id: "split-dup" }),
          ]),
        ).rejects.toThrow();
        const splits = await repository.listFinanceTransactionSplits(txn.id);
        expect(splits.map((split) => split.amountMinor)).toEqual([-1000]);
      });

      it("saving the splits that are already stored writes nothing: createdAt and updatedAt stay", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-split", amountMinor: -1000 }),
        );
        const input = [
          buildSplit(txn.id, -600, { id: "split-a" }),
          buildSplit(txn.id, -400, { id: "split-b", categoryId: "fincat:transport" }),
        ];
        const saved = await repository.saveFinanceTransactionSplits(txn.id, input);
        const children = await repository.listFinanceTransactionSplits(txn.id);

        vi.setSystemTime(new Date("2026-04-09T12:00:00.000Z"));
        const again = await repository.saveFinanceTransactionSplits(txn.id, input);
        expect(again).toEqual(saved);
        expect(await repository.listFinanceTransactionSplits(txn.id)).toEqual(children);
        expect(await repository.getFinanceTransaction(txn.id)).toEqual(saved);

        // Removing nothing from a transaction that has no splits is a no-op too.
        const plain = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-plain", amountMinor: -50 }),
        );
        vi.setSystemTime(new Date("2026-04-10T12:00:00.000Z"));
        expect(await repository.saveFinanceTransactionSplits(plain.id, [])).toEqual(plain);

        // Anything different is a real save: new amounts, a new id, another order, a removal.
        vi.setSystemTime(new Date("2026-04-11T12:00:00.000Z"));
        const changed = await repository.saveFinanceTransactionSplits(txn.id, [
          buildSplit(txn.id, -700, { id: "split-a" }),
          buildSplit(txn.id, -300, { id: "split-b", categoryId: "fincat:transport" }),
        ]);
        expect(changed.updatedAt).not.toBe(saved.updatedAt);
        const rewritten = await repository.listFinanceTransactionSplits(txn.id);
        expect(rewritten.map((split) => split.amountMinor)).toEqual([-700, -300]);
        expect(rewritten.every((split) => split.createdAt !== children[0]?.createdAt)).toBe(true);
        const reordered = await repository.saveFinanceTransactionSplits(txn.id, [
          buildSplit(txn.id, -300, { id: "split-b", categoryId: "fincat:transport" }),
          buildSplit(txn.id, -700, { id: "split-a" }),
        ]);
        expect(
          (await repository.listFinanceTransactionSplits(txn.id)).map((split) => split.id),
        ).toEqual(["split-b", "split-a"]);
        expect(reordered.hasSplits).toBe(true);
        const cleared = await repository.saveFinanceTransactionSplits(txn.id, []);
        expect(cleared.hasSplits).toBe(false);
        expect(await repository.listFinanceTransactionSplits(txn.id)).toEqual([]);
      });

      it("a split save that changes only the notes, only the order, the count or an empty id still rewrites the children and bumps the parent", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-split", amountMinor: -1000 }),
        );
        const a = (notes: string | null = null) =>
          buildSplit(txn.id, -600, { id: "split-a", notes });
        const b = buildSplit(txn.id, -400, { id: "split-b", categoryId: "fincat:transport" });
        let saved = await repository.saveFinanceTransactionSplits(txn.id, [a(), b]);

        const expectRewrite = async (next: FinanceTransactionSplit[], day: number) => {
          vi.setSystemTime(new Date(`2026-04-${String(day).padStart(2, "0")}T12:00:00.000Z`));
          const before = await repository.listFinanceTransactionSplits(txn.id);
          const result = await repository.saveFinanceTransactionSplits(txn.id, next);
          const after = await repository.listFinanceTransactionSplits(txn.id);
          expect(result.updatedAt).not.toBe(saved.updatedAt); // the parent is bumped
          expect(after.every((split) => split.createdAt !== before[0]?.createdAt)).toBe(true);
          saved = result;
          return after;
        };

        // Only the notes of one split change.
        const noted = await expectRewrite([a("a note"), b], 9);
        expect(noted.map((split) => split.notes)).toEqual(["a note", null]);
        // Only the order of the same splits changes.
        const swapped = await expectRewrite([b, a("a note")], 10);
        expect(swapped.map((split) => split.id)).toEqual(["split-b", "split-a"]);
        // The count changes.
        const fewer = await expectRewrite(
          [buildSplit(txn.id, -1000, { id: "split-a", notes: "a note" })],
          11,
        );
        expect(fewer).toHaveLength(1);
        // An empty id is a new split.
        const fresh = await expectRewrite(
          [buildSplit(txn.id, -1000, { id: "", notes: "a note" })],
          12,
        );
        expect(fresh).toHaveLength(1);
        expect(fresh[0]?.id).not.toBe("");
      });

      it("removing every split from a parent still flagged as split repairs the parent", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const flagged = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-flagged",
            amountMinor: -1000,
            hasSplits: true,
            categoryId: "fincat:split",
            categorySource: "user",
          }),
        );
        expect(await repository.listFinanceTransactionSplits(flagged.id)).toEqual([]);
        vi.setSystemTime(new Date("2026-04-09T12:00:00.000Z"));
        const repaired = await repository.saveFinanceTransactionSplits(flagged.id, []);
        expect(repaired).toMatchObject({
          hasSplits: false,
          categoryId: "fincat:non-categorise",
          categorySource: "default",
        });
        expect(repaired.updatedAt).not.toBe(flagged.updatedAt);
      });

      it("restores an ordinary category when the final split is removed", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-split", amountMinor: -1000 }),
        );
        await repository.saveFinanceTransactionSplits(txn.id, [buildSplit(txn.id, -1000)]);

        const cleared = await repository.saveFinanceTransactionSplits(txn.id, []);
        expect(cleared.hasSplits).toBe(false);
        expect(cleared.categoryId).toBe("fincat:non-categorise");
        expect(cleared.categorySource).toBe("default");
      });

      it("reassigns split category references when archiving a category", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(
          buildFinanceTransaction({ id: "txn-split", amountMinor: -1000 }),
        );
        await repository.saveFinanceTransactionSplits(txn.id, [
          buildSplit(txn.id, -1000, { categoryId: "fincat:alimentation.epicerie" }),
        ]);

        await repository.archiveFinanceCategory(
          "fincat:alimentation.epicerie",
          "fincat:transport.essence",
        );
        const splits = await repository.listFinanceTransactionSplits(txn.id);
        expect(splits[0].categoryId).toBe("fincat:transport.essence");
      });

      it("marks every all_matching correction as user-owned so later imports keep it", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const a = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-a",
            descriptionRaw: "VIREMENT FRAIS",
            merchantKey: "VIREMENT FRAIS",
          }),
        );
        const b = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-b",
            descriptionRaw: "VIREMENT FRAIS",
            merchantKey: "VIREMENT FRAIS",
          }),
        );
        await repository.setFinanceTransactionCategory({
          transactionId: a.id,
          categoryId: "fincat:transport.essence",
          scope: "all_matching",
        });
        await expect(repository.getFinanceTransaction(b.id)).resolves.toMatchObject({
          categorySource: "user",
        });

        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "later.csv",
          fileHash: "hash-later",
          rows: [importRow({ descriptionRaw: "COFFEE", merchantKey: "COFFEE", amountMinor: -300 })],
        });
        await expect(repository.getFinanceTransaction(b.id)).resolves.toMatchObject({
          categoryId: "fincat:transport.essence",
        });
      });

      it("round-trips import profile amount separators", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceImportProfile({
          id: "",
          name: "FR",
          signature: "sig-sep",
          columnMap: { date: 0, description: 1, amount: 2 },
          dateFormat: "YYYY-MM-DD",
          amountMode: "single_signed",
          signConvention: null,
          decimalSeparator: ",",
          thousandsSeparator: " ",
          defaultAccountId: null,
          createdAt: "",
          updatedAt: "",
          lastUsedAt: null,
        });
        const found = await repository.findFinanceImportProfileBySignature("sig-sep");
        expect(found).toMatchObject({
          id: saved.id,
          decimalSeparator: ",",
          thousandsSeparator: " ",
        });
      });

      it("does not re-pair a grouped transfer leg with a later matching row", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-checking" }));
        await repository.saveFinanceAccount(
          account({ id: "account-invest", name: "Placements", onBudget: false }),
        );
        await repository.saveFinanceAccount(account({ id: "account-savings", name: "Épargne" }));

        await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "one.csv",
          fileHash: "hash-one",
          rows: [
            importRow({ accountId: "account-checking", amountMinor: -5000, descriptionRaw: "A" }),
            importRow({ accountId: "account-invest", amountMinor: 5000, descriptionRaw: "A" }),
          ],
        });
        const before = await repository.listFinanceTransactions({
          accountIds: ["account-checking"],
        });
        expect(before[0].isTransfer).toBe(true);

        await repository.importFinanceTransactions({
          accountId: "account-savings",
          profileId: null,
          fileName: "two.csv",
          fileHash: "hash-two",
          rows: [
            importRow({ accountId: "account-savings", amountMinor: 5000, descriptionRaw: "B" }),
          ],
        });
        const after = await repository.listFinanceTransactions({
          accountIds: ["account-checking"],
        });
        expect(after[0].transferGroupId).toBe(before[0].transferGroupId);
        expect(after[0].excludedFromBudget).toBe(before[0].excludedFromBudget);
      });

      it("refuses to undo a batch whose rows belong to an account covered by a newer batch", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-a" }));
        await repository.saveFinanceAccount(account({ id: "account-b", name: "B" }));
        const rowB = importRow({
          accountId: "account-b",
          descriptionRaw: "B ROW",
          merchantKey: "B",
        });

        const first = await repository.importFinanceTransactions({
          accountId: "account-a",
          profileId: null,
          fileName: "mixed.csv",
          fileHash: "hash-mixed",
          rows: [importRow({ accountId: "account-a", descriptionRaw: "A ROW" }), rowB],
        });
        await repository.importFinanceTransactions({
          accountId: "account-b",
          profileId: null,
          fileName: "b.csv",
          fileHash: "hash-b",
          rows: [rowB],
        });

        await expect(repository.undoFinanceImportBatch(first.batchId)).rejects.toThrow(
          /most recent batch/,
        );
        await expect(repository.countFinanceTransactions({})).resolves.toBe(2);
      });

      it("keeps a user-categorized transfer partner's category when the other leg is undone", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-checking" }));
        await repository.saveFinanceAccount(account({ id: "account-savings", name: "Épargne" }));

        await repository.importFinanceTransactions({
          accountId: "account-checking",
          profileId: null,
          fileName: "c.csv",
          fileHash: "hash-c",
          rows: [
            importRow({ accountId: "account-checking", amountMinor: -5000, descriptionRaw: "VIR" }),
          ],
        });
        const savings = await repository.importFinanceTransactions({
          accountId: "account-savings",
          profileId: null,
          fileName: "s.csv",
          fileHash: "hash-s",
          rows: [
            importRow({ accountId: "account-savings", amountMinor: 5000, descriptionRaw: "VIR" }),
          ],
        });
        const [checking] = await repository.listFinanceTransactions({
          accountIds: ["account-checking"],
        });
        await repository.setFinanceTransactionCategory({
          transactionId: checking.id,
          categoryId: "fincat:transport.essence",
          scope: "this",
        });

        await repository.undoFinanceImportBatch(savings.batchId);
        await expect(repository.getFinanceTransaction(checking.id)).resolves.toMatchObject({
          categoryId: "fincat:transport.essence",
          categorySource: "user",
          isTransfer: false,
          transferGroupId: null,
        });
      });

      it("keeps a concurrent finance write that lands while an import is running", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));

        const [, saved] = await Promise.all([
          repository.importFinanceTransactions({
            accountId: "account-1",
            profileId: null,
            fileName: "big.csv",
            fileHash: "hash-big",
            rows: [importRow()],
          }),
          repository.saveFinancePerson(person({ displayName: "Concurrent" })),
        ]);
        await expect(repository.listFinancePeople()).resolves.toEqual([
          expect.objectContaining({ id: saved.id, displayName: "Concurrent" }),
        ]);
      });

      it("saves and finds an import profile by signature", async () => {
        const repository = await factory();
        const saved = await repository.saveFinanceImportProfile({
          id: "",
          name: "Mon profil",
          signature: "sig-123",
          columnMap: { date: 0, description: 1, amount: 2 },
          dateFormat: "YYYY-MM-DD",
          amountMode: "single_signed",
          signConvention: null,
          defaultAccountId: null,
          createdAt: "",
          updatedAt: "",
          lastUsedAt: null,
        });

        await expect(repository.listFinanceImportProfiles()).resolves.toEqual([
          expect.objectContaining({ id: saved.id }),
        ]);
        await expect(repository.findFinanceImportProfileBySignature("sig-123")).resolves.toEqual(
          expect.objectContaining({ id: saved.id }),
        );
        await expect(repository.findFinanceImportProfileBySignature("missing")).resolves.toBeNull();
      });

      it("rejects saving a different-id profile with a signature already in use", async () => {
        const repository = await factory();
        await repository.saveFinanceImportProfile({
          id: "profile-a",
          name: "Profil A",
          signature: "sig-shared",
          columnMap: { date: 0, description: 1, amount: 2 },
          dateFormat: "YYYY-MM-DD",
          amountMode: "single_signed",
          signConvention: null,
          defaultAccountId: null,
          createdAt: "",
          updatedAt: "",
          lastUsedAt: null,
        });

        await expect(
          repository.saveFinanceImportProfile({
            id: "profile-b",
            name: "Profil B",
            signature: "sig-shared",
            columnMap: { date: 0, description: 1, amount: 2 },
            dateFormat: "YYYY-MM-DD",
            amountMode: "single_signed",
            signConvention: null,
            defaultAccountId: null,
            createdAt: "",
            updatedAt: "",
            lastUsedAt: null,
          }),
        ).rejects.toThrow();

        // Re-saving under the *same* id as the existing signature holder is an
        // upsert, not a conflict — this is exactly how a repeat CSV import
        // reuses its matched profile id (see FinanceImportPage).
        await expect(
          repository.saveFinanceImportProfile({
            id: "profile-a",
            name: "Profil A renommé",
            signature: "sig-shared",
            columnMap: { date: 0, description: 1, amount: 2 },
            dateFormat: "YYYY-MM-DD",
            amountMode: "single_signed",
            signConvention: null,
            defaultAccountId: null,
            createdAt: "",
            updatedAt: "",
            lastUsedAt: null,
          }),
        ).resolves.toMatchObject({ id: "profile-a", name: "Profil A renommé" });
      });

      it("saves category suggestions and decideFinanceCategorySuggestion applies and records the decision", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());

        const [saved] = await repository.saveFinanceCategorySuggestions([
          {
            id: "",
            transactionId: txn.id,
            merchantKey: txn.merchantKey,
            suggestedCategoryId: "fincat:alimentation.epicerie",
            confidence: 0.6,
            origin: "seed",
            rationale: null,
            model: null,
            promptVersion: null,
            status: "pending",
            decidedAt: null,
            createdAt: "",
          },
        ]);

        await expect(repository.listFinanceCategorySuggestions("pending")).resolves.toEqual([
          expect.objectContaining({ id: saved.id }),
        ]);

        const decided = await repository.decideFinanceCategorySuggestion(saved.id, {
          status: "accepted",
        });

        expect(decided.status).toBe("accepted");
        await expect(repository.getFinanceTransaction(txn.id)).resolves.toMatchObject({
          categoryId: "fincat:alimentation.epicerie",
          categorySource: "user",
        });
      });

      it("import auto-applies a matching rule's category and bumps its applied_count", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const rule = await repository.saveFinanceRule({
          id: "",
          name: "Épicerie IGA",
          priority: 0,
          enabled: true,
          matcher: { descriptionContains: "IGA" },
          actions: { categoryId: "fincat:alimentation.epicerie" },
          createdAt: "",
          updatedAt: "",
          lastAppliedAt: null,
          appliedCount: 0,
        });

        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-rule",
          rows: [importRow({ accountId: "account-1", descriptionRaw: "IGA MONTREAL" })],
        });

        const [txn] = await repository.listFinanceTransactions({});
        expect(txn).toMatchObject({
          categoryId: "fincat:alimentation.epicerie",
          categorySource: "rule",
        });
        await expect(repository.listFinanceRules()).resolves.toEqual([
          expect.objectContaining({ id: rule.id, appliedCount: 1 }),
        ]);
      });

      it("import auto-applies learned merchant memory at/above the confidence and hit-count thresholds", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.upsertFinanceMerchantMemory({
          merchantKey: "IGA MONTREAL",
          accountId: "",
          sign: -1,
          categoryId: "fincat:alimentation.epicerie",
          hitCount: 5,
          correctionCount: 0,
          confidence: 0.9,
          source: "user_correction",
          lastAppliedAt: null,
          createdAt: "",
          updatedAt: "",
        });

        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-memory",
          rows: [importRow({ accountId: "account-1", descriptionRaw: "IGA MONTREAL" })],
        });

        const [txn] = await repository.listFinanceTransactions({});
        expect(txn).toMatchObject({
          categoryId: "fincat:alimentation.epicerie",
          categorySource: "memory",
        });
      });

      it("import below-threshold memory creates a pending suggestion instead of auto-applying", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.upsertFinanceMerchantMemory({
          merchantKey: "IGA MONTREAL",
          accountId: "",
          sign: -1,
          categoryId: "fincat:alimentation.epicerie",
          hitCount: 1,
          correctionCount: 0,
          confidence: 0.6,
          source: "user_correction",
          lastAppliedAt: null,
          createdAt: "",
          updatedAt: "",
        });

        const summary = await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-memory-low",
          rows: [importRow({ accountId: "account-1", descriptionRaw: "IGA MONTREAL" })],
        });

        expect(summary.pendingSuggestions).toBe(1);
        const [txn] = await repository.listFinanceTransactions({});
        expect(txn.categoryId).toBe("fincat:non-categorise");
        await expect(repository.listFinanceCategorySuggestions("pending")).resolves.toEqual([
          expect.objectContaining({
            transactionId: txn.id,
            suggestedCategoryId: "fincat:alimentation.epicerie",
            origin: "memory",
          }),
        ]);
      });

      it("import falls back to a seed heuristic suggestion when no rule or memory matches", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));

        const summary = await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-seed",
          rows: [
            importRow({
              accountId: "account-1",
              descriptionRaw: "METRO PLUS",
              merchantKey: "METRO PLUS",
            }),
          ],
        });

        expect(summary.pendingSuggestions).toBe(1);
        await expect(repository.listFinanceCategorySuggestions("pending")).resolves.toEqual([
          expect.objectContaining({
            suggestedCategoryId: "fincat:alimentation.epicerie",
            origin: "seed",
          }),
        ]);
      });

      it("a dismissed suggestion suppresses the same (merchant, category) pair on the next import", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.upsertFinanceMerchantMemory({
          merchantKey: "IGA MONTREAL",
          accountId: "",
          sign: -1,
          categoryId: "fincat:alimentation.epicerie",
          hitCount: 1,
          correctionCount: 0,
          confidence: 0.6,
          source: "user_correction",
          lastAppliedAt: null,
          createdAt: "",
          updatedAt: "",
        });

        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export.csv",
          fileHash: "hash-dismiss-1",
          rows: [importRow({ accountId: "account-1", descriptionRaw: "IGA MONTREAL" })],
        });
        const [pending] = await repository.listFinanceCategorySuggestions("pending");
        await repository.decideFinanceCategorySuggestion(pending.id, { status: "dismissed" });

        // A different date/amount than the first import's row, so this is a
        // genuinely new transaction (not an exact-hash dedupe) and actually
        // runs through classification rather than being skipped as a
        // duplicate — the prior version of this test imported the identical
        // row twice, which made the assertion vacuously true.
        const summary = await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "export2.csv",
          fileHash: "hash-dismiss-2",
          rows: [
            importRow({
              accountId: "account-1",
              postedDate: "2026-04-15",
              amountMinor: -999,
              descriptionRaw: "IGA MONTREAL",
            }),
          ],
        });

        expect(summary.imported).toBe(1);
        expect(summary.pendingSuggestions).toBe(0);
      });

      it("accepting a suggestion reinforces memory like a manual correction", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());
        const [saved] = await repository.saveFinanceCategorySuggestions([
          {
            id: "",
            transactionId: txn.id,
            merchantKey: txn.merchantKey,
            suggestedCategoryId: "fincat:alimentation.epicerie",
            confidence: 0.6,
            origin: "seed",
            rationale: null,
            model: null,
            promptVersion: null,
            status: "pending",
            decidedAt: null,
            createdAt: "",
          },
        ]);

        await repository.decideFinanceCategorySuggestion(saved.id, { status: "accepted" });

        await expect(
          repository.listFinanceMerchantMemory({ merchantKey: txn.merchantKey }),
        ).resolves.toEqual([
          expect.objectContaining({
            categoryId: "fincat:alimentation.epicerie",
            hitCount: 1,
          }),
        ]);
      });

      it("correcting a suggestion flips memory to the chosen category with confidence reset to 0.6", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const txn = await repository.saveFinanceTransaction(buildFinanceTransaction());
        await repository.upsertFinanceMerchantMemory({
          merchantKey: txn.merchantKey,
          accountId: txn.accountId,
          sign: -1,
          categoryId: "fincat:alimentation.epicerie",
          hitCount: 5,
          correctionCount: 0,
          confidence: 0.9,
          source: "user_correction",
          lastAppliedAt: null,
          createdAt: "",
          updatedAt: "",
        });
        const [saved] = await repository.saveFinanceCategorySuggestions([
          {
            id: "",
            transactionId: txn.id,
            merchantKey: txn.merchantKey,
            suggestedCategoryId: "fincat:alimentation.epicerie",
            confidence: 0.6,
            origin: "seed",
            rationale: null,
            model: null,
            promptVersion: null,
            status: "pending",
            decidedAt: null,
            createdAt: "",
          },
        ]);

        await repository.decideFinanceCategorySuggestion(saved.id, {
          status: "corrected",
          categoryId: "fincat:alimentation.restaurants",
        });

        await expect(
          repository.listFinanceMerchantMemory({ merchantKey: txn.merchantKey }),
        ).resolves.toEqual([
          expect.objectContaining({
            categoryId: "fincat:alimentation.restaurants",
            confidence: 0.6,
            correctionCount: 1,
          }),
        ]);
      });

      it("reclassifyFinancePending applies a newly created rule to existing non-user rows, never a user-set one", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const pending = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-pending",
            descriptionRaw: "IGA MONTREAL",
            merchantKey: "IGA MONTREAL",
          }),
        );
        const userSet = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-user",
            descriptionRaw: "IGA MONTREAL",
            merchantKey: "IGA MONTREAL",
            categoryId: "fincat:logement.entretien",
            categorySource: "user",
          }),
        );

        await repository.saveFinanceRule({
          id: "",
          name: "Épicerie IGA",
          priority: 0,
          enabled: true,
          matcher: { descriptionContains: "IGA" },
          actions: { categoryId: "fincat:alimentation.epicerie" },
          createdAt: "",
          updatedAt: "",
          lastAppliedAt: null,
          appliedCount: 0,
        });

        const result = await repository.reclassifyFinancePending();
        expect(result.reclassified).toBe(1);

        await expect(repository.getFinanceTransaction(pending.id)).resolves.toMatchObject({
          categoryId: "fincat:alimentation.epicerie",
          categorySource: "rule",
        });
        await expect(repository.getFinanceTransaction(userSet.id)).resolves.toMatchObject({
          categoryId: "fincat:logement.entretien",
          categorySource: "user",
        });
      });

      it("a reclassify pass that decides nothing new writes nothing: updatedAt and the rule counters stay", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-04-08T12:00:00.000Z"));
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "noop.csv",
          fileHash: "hash-noop-1",
          rows: [
            importRow({ accountId: "account-1", descriptionRaw: "IGA MONTREAL" }),
            importRow({
              accountId: "account-1",
              amountMinor: -777,
              descriptionRaw: "UNKNOWN SHOP",
              merchantKey: "UNKNOWN SHOP",
            }),
          ],
        });
        const rule = await repository.saveFinanceRule({
          id: "",
          name: "Épicerie IGA",
          priority: 0,
          enabled: true,
          matcher: { descriptionContains: "IGA" },
          actions: { categoryId: "fincat:alimentation.epicerie" },
          createdAt: "",
          updatedAt: "",
          lastAppliedAt: null,
          appliedCount: 0,
        });
        const first = await repository.reclassifyFinancePending();
        expect(first.reclassified).toBe(1);
        const transactions = await repository.listFinanceTransactions({});
        const rules = await repository.listFinanceRules();
        const suggestions = await repository.listFinanceCategorySuggestions();

        // Let the wall clock move so a pointless write would show in `updatedAt`.
        vi.setSystemTime(new Date(Date.now() + 60_000));
        const again = await repository.reclassifyFinancePending();
        expect(again.reclassified).toBe(0);
        expect(await repository.listFinanceTransactions({})).toEqual(transactions);
        expect(await repository.listFinanceRules()).toEqual(rules);
        expect(await repository.listFinanceCategorySuggestions()).toEqual(suggestions);
        expect(rules.find((candidate) => candidate.id === rule.id)?.appliedCount).toBe(1);
      });

      it("retires a pending suggestion when a rule supersedes it, and a repeated decision is a no-op", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "stale.csv",
          fileHash: "hash-stale-1",
          rows: [importRow({ accountId: "account-1", descriptionRaw: "IGA MONTREAL" })],
        });
        expect(await repository.listFinanceCategorySuggestions("pending")).toHaveLength(1);

        await repository.saveFinanceRule({
          id: "",
          name: "Resto",
          priority: 0,
          enabled: true,
          matcher: { descriptionContains: "IGA" },
          actions: { categoryId: "fincat:alimentation.restaurants" },
          createdAt: "",
          updatedAt: "",
          lastAppliedAt: null,
          appliedCount: 0,
        });
        await repository.reclassifyFinancePending();
        expect(await repository.listFinanceCategorySuggestions("pending")).toHaveLength(0);
      });

      it("retires pending suggestions on a manual category change and never learns twice from one suggestion", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "twice.csv",
          fileHash: "hash-twice-1",
          rows: [importRow({ accountId: "account-1", descriptionRaw: "IGA MONTREAL" })],
        });
        const [pending] = await repository.listFinanceCategorySuggestions("pending");
        await repository.decideFinanceCategorySuggestion(pending.id, { status: "accepted" });
        const first = await repository.listFinanceMerchantMemory();
        await repository.decideFinanceCategorySuggestion(pending.id, { status: "accepted" });
        expect(await repository.listFinanceMerchantMemory()).toEqual(first);

        await repository.importFinanceTransactions({
          accountId: "account-1",
          profileId: null,
          fileName: "manual.csv",
          fileHash: "hash-manual-1",
          rows: [
            importRow({
              accountId: "account-1",
              postedDate: "2026-05-01",
              amountMinor: -1234,
              descriptionRaw: "VIDEOTRON LTEE",
            }),
          ],
        });
        const [telecom] = await repository.listFinanceCategorySuggestions("pending");
        await repository.setFinanceTransactionCategory({
          transactionId: telecom.transactionId,
          categoryId: "fincat:alimentation.restaurants",
          scope: "this",
        });
        expect(await repository.listFinanceCategorySuggestions("pending")).toHaveLength(0);
      });

      it("reclassifyFinancePending leaves an all_matching-backfilled category in place when the new pass only suggests", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-1" }));
        const first = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-1",
            merchantKey: "GENERIC MERCHANT",
            descriptionRaw: "GENERIC MERCHANT",
          }),
        );
        const second = await repository.saveFinanceTransaction(
          buildFinanceTransaction({
            id: "txn-2",
            merchantKey: "GENERIC MERCHANT",
            descriptionRaw: "GENERIC MERCHANT",
          }),
        );

        // "GENERIC MERCHANT" matches no rule, no memory, and no seed, so a
        // fresh classification pass on `second` alone would only ever
        // produce the Uncategorized default — exactly the "default" outcome
        // this test exercises against the row's already-backfilled category.
        await repository.setFinanceTransactionCategory({
          transactionId: first.id,
          categoryId: "fincat:loisirs.abonnements",
          scope: "all_matching",
        });
        await expect(repository.getFinanceTransaction(second.id)).resolves.toMatchObject({
          categoryId: "fincat:loisirs.abonnements",
        });

        const result = await repository.reclassifyFinancePending();
        expect(result.reclassified).toBe(0);

        await expect(repository.getFinanceTransaction(second.id)).resolves.toMatchObject({
          categoryId: "fincat:loisirs.abonnements",
        });
      });

      it("imports 5 000 rows in one call with no reentrancy error", async () => {
        const repository = await factory();
        await repository.saveFinanceAccount(account({ id: "account-bulk" }));

        const rows: FinanceImportRow[] = Array.from({ length: 5_000 }, (_, index) => {
          const day = String((index % 27) + 1).padStart(2, "0");
          return importRow({
            accountId: "account-bulk",
            postedDate: `2026-01-${day}`,
            amountMinor: -(100 + (index % 500)),
            descriptionRaw: `MERCHANT ${index % 50}`,
            merchantKey: `MERCHANT ${index % 50}`,
          });
        });

        const summary = await repository.importFinanceTransactions({
          accountId: "account-bulk",
          profileId: null,
          fileName: "bulk.csv",
          fileHash: "hash-bulk",
          rows,
        });

        expect(summary.imported).toBe(5_000);
        await expect(repository.countFinanceTransactions({})).resolves.toBe(5_000);
      });

      describe("budget", () => {
        it("assigns money and reads it back", async () => {
          const repository = await factory();
          await repository.seedFinanceDefaultCategories();

          const saved = await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            5_000,
          );
          expect(saved).toMatchObject({
            monthKey: "2026-01",
            categoryId: "fincat:alimentation.epicerie",
            assignedMinor: 5_000,
            overspendPolicy: "reduce_next_ready_to_assign",
          });

          const state = await repository.computeFinanceBudgetState("2026-01", "CAD");
          expect(state.categories).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                categoryId: "fincat:alimentation.epicerie",
                assignedMinor: 5_000,
                availableMinor: 5_000,
              }),
            ]),
          );
        });

        it("deletes the row when assigning 0", async () => {
          const repository = await factory();
          await repository.seedFinanceDefaultCategories();
          await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            5_000,
          );

          const result = await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            0,
          );

          expect(result).toBeNull();
          const state = await repository.computeFinanceBudgetState("2026-01", "CAD");
          const category = state.categories.find(
            (c) => c.categoryId === "fincat:alimentation.epicerie",
          );
          expect(category?.assignedMinor ?? 0).toBe(0);
        });

        it("rejects assigning to an income-kind category", async () => {
          const repository = await factory();
          await repository.seedFinanceDefaultCategories();

          await expect(
            repository.setFinanceBudgetAssignment("2026-01", "fincat:revenu.salaire", 1_000),
          ).rejects.toThrow();
        });

        it("propagates an overspend policy change to the entry and every later existing entry", async () => {
          const repository = await factory();
          await repository.seedFinanceDefaultCategories();
          await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            1_000,
          );
          await repository.setFinanceBudgetAssignment(
            "2026-03",
            "fincat:alimentation.epicerie",
            1_000,
          );

          await repository.setFinanceCategoryOverspendPolicy(
            "2026-01",
            "fincat:alimentation.epicerie",
            "carry_negative",
          );

          const janAssignment = await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            1_000,
          );
          expect(janAssignment?.overspendPolicy).toBe("carry_negative");

          const marchAssignment = await repository.setFinanceBudgetAssignment(
            "2026-03",
            "fincat:alimentation.epicerie",
            1_000,
          );
          expect(marchAssignment?.overspendPolicy).toBe("carry_negative");

          // February never had an entry, so the policy change must not create one —
          // its default policy stays `reduce_next_ready_to_assign`, not `carry_negative`.
          const februaryState = await repository.computeFinanceBudgetState("2026-02", "CAD");
          const february = februaryState.categories.find(
            (c) => c.categoryId === "fincat:alimentation.epicerie",
          );
          expect(february?.overspendPolicy).toBe("reduce_next_ready_to_assign");
        });

        it("computeFinanceBudgetState matches the pure function given the same rows", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-income",
              accountId: "account-1",
              postedDate: "2026-01-02",
              amountMinor: 10_000,
              categoryId: "fincat:revenu.salaire",
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-spend",
              accountId: "account-1",
              postedDate: "2026-01-10",
              amountMinor: -3_000,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );
          await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            3_000,
          );

          const state = await repository.computeFinanceBudgetState("2026-01", "CAD");
          expect(state.readyToAssignMinor).toBe(7_000);
          expect(state.onBudgetBalanceMinor).toBe(7_000);
          expect(state.categories).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                categoryId: "fincat:alimentation.epicerie",
                assignedMinor: 3_000,
                activityMinor: -3_000,
                availableMinor: 0,
              }),
            ]),
          );
        });

        it("scopes budget arithmetic to the requested base currency", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(
            account({ id: "cad", currency: "CAD", openingBalanceMinor: 10_000 }),
          );
          await repository.saveFinanceAccount(
            account({ id: "jpy", currency: "JPY", openingBalanceMinor: 500_000 }),
          );
          await repository.seedFinanceDefaultCategories();
          const categories = await repository.listFinanceCategories();
          const salary = categories.find((category) => category.id === "fincat:revenu.salaire");
          expect(salary).toBeDefined();
          await repository.saveFinanceCategory({ ...salary!, defersToNextMonth: true });

          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "cad-spend",
              accountId: "cad",
              amountMinor: -2_000,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );
          const splitParent = await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "cad-split",
              accountId: "cad",
              amountMinor: -3_000,
              categoryId: "fincat:split",
              hasSplits: true,
            }),
          );
          await repository.saveFinanceTransactionSplits(splitParent.id, [
            {
              id: "",
              transactionId: splitParent.id,
              amountMinor: -1_000,
              categoryId: "fincat:alimentation.epicerie",
              notes: null,
              sortOrder: 0,
              createdAt: "",
            },
            {
              id: "",
              transactionId: splitParent.id,
              amountMinor: -2_000,
              categoryId: "fincat:loisirs.sorties",
              notes: null,
              sortOrder: 1,
              createdAt: "",
            },
          ]);
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "cad-excluded",
              accountId: "cad",
              amountMinor: -700,
              excludedFromBudget: true,
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "cad-deferred",
              accountId: "cad",
              amountMinor: 4_000,
              categoryId: "fincat:revenu.salaire",
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "jpy-income",
              accountId: "jpy",
              amountMinor: 100_000,
              currency: "JPY",
              categoryId: "fincat:revenu.salaire",
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "jpy-spend",
              accountId: "jpy",
              amountMinor: -50_000,
              currency: "JPY",
              categoryId: "fincat:alimentation.epicerie",
            }),
          );

          const cad = await repository.computeFinanceBudgetState("2026-04", "CAD");
          expect(cad.onBudgetBalanceMinor).toBe(8_300);
          expect(cad.readyToAssignMinor).toBe(9_300);
          expect(cad.categories).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                categoryId: "fincat:alimentation.epicerie",
                activityMinor: -3_000,
              }),
              expect.objectContaining({
                categoryId: "fincat:loisirs.sorties",
                activityMinor: -2_000,
              }),
            ]),
          );

          const jpy = await repository.computeFinanceBudgetState("2026-04", "JPY");
          expect(jpy.onBudgetBalanceMinor).toBe(550_000);
          expect(jpy.categories).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                categoryId: "fincat:alimentation.epicerie",
                activityMinor: -50_000,
              }),
            ]),
          );
        });

        it("closes and reopens a month without changing arithmetic", async () => {
          const repository = await factory();
          await repository.seedFinanceDefaultCategories();

          const closed = await repository.setFinanceBudgetMonthClosed("2026-01", true);
          expect(closed.closedAt).not.toBeNull();

          const reopened = await repository.setFinanceBudgetMonthClosed("2026-01", false);
          expect(reopened.closedAt).toBeNull();
        });

        it("persists the ready-to-assign note", async () => {
          const repository = await factory();
          const saved = await repository.setFinanceBudgetReadyToAssignNote(
            "2026-01",
            "Réservé pour les vacances",
          );
          expect(saved.readyToAssignNote).toBe("Réservé pour les vacances");

          const reloaded = await repository.getFinanceBudgetMonth("2026-01");
          expect(reloaded.readyToAssignNote).toBe("Réservé pour les vacances");
        });

        it("onBudgetBalance includes an excluded_from_budget transaction that activity ignores", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-income",
              accountId: "account-1",
              postedDate: "2026-01-02",
              amountMinor: 10_000,
              categoryId: "fincat:revenu.salaire",
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-excluded",
              accountId: "account-1",
              postedDate: "2026-01-15",
              amountMinor: -4_000,
              categoryId: "fincat:non-categorise",
              excludedFromBudget: true,
            }),
          );

          const state = await repository.computeFinanceBudgetState("2026-01", "CAD");
          expect(state.onBudgetBalanceMinor).toBe(6_000);
          expect(state.readyToAssignMinor).toBe(6_000);
          const uncategorized = state.categories.find(
            (c) => c.categoryId === "fincat:non-categorise",
          );
          expect(uncategorized?.activityMinor ?? 0).toBe(0);
        });

        it("keeps a zero row that carries a non-default overspend policy", async () => {
          const repository = await factory();
          await repository.seedFinanceDefaultCategories();
          await repository.setFinanceCategoryOverspendPolicy(
            "2026-01",
            "fincat:alimentation.epicerie",
            "carry_negative",
          );

          await repository.setFinanceBudgetAssignment("2026-01", "fincat:alimentation.epicerie", 0);

          const state = await repository.computeFinanceBudgetState("2026-01", "CAD");
          expect(
            state.categories.find((c) => c.categoryId === "fincat:alimentation.epicerie")
              ?.overspendPolicy,
          ).toBe("carry_negative");
        });

        it("applyFinanceCoverOverspending moves both rows together", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-spend",
              accountId: "account-1",
              postedDate: "2026-01-10",
              amountMinor: -1_200,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );
          await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            1_000,
          );
          await repository.setFinanceBudgetAssignment("2026-01", "fincat:loisirs.sorties", 100);

          const result = await repository.applyFinanceCoverOverspending(
            "2026-01",
            "CAD",
            "fincat:loisirs.sorties",
            "fincat:alimentation.epicerie",
          );

          expect(result.amountMinor).toBe(100);
          const state = await repository.computeFinanceBudgetState("2026-01", "CAD");
          const assigned = (id: string) =>
            state.categories.find((c) => c.categoryId === id)?.assignedMinor;
          expect(assigned("fincat:alimentation.epicerie")).toBe(1_100);
          expect(assigned("fincat:loisirs.sorties")).toBe(0);
        });

        it("computeFinanceCoverOverspending delegates to the pure helper", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-spend",
              accountId: "account-1",
              postedDate: "2026-01-10",
              amountMinor: -1_200,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );
          await repository.setFinanceBudgetAssignment(
            "2026-01",
            "fincat:alimentation.epicerie",
            1_000,
          );
          await repository.setFinanceBudgetAssignment("2026-01", "fincat:loisirs.sorties", 100);

          const result = await repository.computeFinanceCoverOverspending(
            "2026-01",
            "CAD",
            "fincat:loisirs.sorties",
            "fincat:alimentation.epicerie",
          );
          expect(result).toEqual({
            amountMinor: 100,
            fromNewAssignedMinor: 0,
            toNewAssignedMinor: 1_100,
          });
        });
      });

      describe("tracking (Phase 6)", () => {
        it("computeFinanceNetWorth matches a hand-computed assets-minus-liabilities fixture", async () => {
          const repository = await factory();
          const checking = await repository.saveFinanceAccount(
            account({ id: "account-checking", type: "checking", openingBalanceMinor: 100_00 }),
          );
          const creditCard = await repository.saveFinanceAccount(
            account({ id: "account-credit", type: "credit_card", openingBalanceMinor: 0 }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-checking",
              accountId: checking.id,
              postedDate: "2026-01-05",
              amountMinor: 200_00,
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-credit",
              accountId: creditCard.id,
              postedDate: "2026-01-10",
              amountMinor: -300_00,
            }),
          );

          const snapshot = await repository.computeFinanceNetWorth("2026-01-31");
          expect(snapshot.assetsMinor).toBe(100_00 + 200_00);
          expect(snapshot.liabilitiesMinor).toBe(300_00);
          expect(snapshot.netWorthMinor).toBe(snapshot.assetsMinor - snapshot.liabilitiesMinor);
          expect(snapshot.liquidAssetsMinor).toBe(100_00 + 200_00);
          expect(snapshot.shortTermDebtMinor).toBe(300_00);
          expect(snapshot.netLiquidityMinor).toBe(0);
        });

        it("computeFinanceCashFlow excludes transfers and sums income/expense", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-income",
              accountId: "account-1",
              postedDate: "2026-02-03",
              amountMinor: 3_000_00,
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-expense",
              accountId: "account-1",
              postedDate: "2026-02-10",
              amountMinor: -500_00,
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-transfer",
              accountId: "account-1",
              postedDate: "2026-02-12",
              amountMinor: -100_00,
              isTransfer: true,
            }),
          );

          const cashFlow = await repository.computeFinanceCashFlow("2026-02");
          expect(cashFlow).toEqual({
            monthKey: "2026-02",
            incomeMinor: 3_000_00,
            expenseMinor: 500_00,
            netMinor: 2_500_00,
          });
        });

        it("category spend drill-down lists exactly the transactions that sum to the figure", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-1",
              accountId: "account-1",
              postedDate: "2026-03-05",
              amountMinor: -80_00,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-2",
              accountId: "account-1",
              postedDate: "2026-03-20",
              amountMinor: -20_00,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );

          const range = { from: "2026-03-01", to: "2026-03-31" };
          const rows = await repository.computeFinanceCategorySpend(range, "category");
          const groceries = rows.find((row) => row.key === "fincat:alimentation.epicerie");
          expect(groceries?.totalMinor).toBe(100_00);

          const drilldown = await repository.listFinanceCategorySpendDrilldown(
            range,
            "category",
            "fincat:alimentation.epicerie",
          );
          const sum = drilldown.reduce((total, line) => total + -line.amountMinor, 0);
          expect(sum).toBe(groceries?.totalMinor);
          expect(drilldown.map((line) => line.transactionId).sort()).toEqual(["txn-1", "txn-2"]);
        });

        it("computeFinanceMerchantSpend and computeFinancePersonSpend group spend", async () => {
          const repository = await factory();
          const alex = await repository.saveFinancePerson(person());
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-1",
              accountId: "account-1",
              postedDate: "2026-03-05",
              amountMinor: -50_00,
              merchantKey: "IGA",
              personId: alex.id,
            }),
          );

          const range = { from: "2026-03-01", to: "2026-03-31" };
          const merchants = await repository.computeFinanceMerchantSpend(range, 5);
          expect(merchants[0]).toMatchObject({ merchantKey: "IGA", totalMinor: 50_00 });

          const persons = await repository.computeFinancePersonSpend(range);
          expect(persons[0]).toMatchObject({ personId: alex.id, totalMinor: 50_00 });
        });

        it("computeFinanceTrend buckets income/expense by month", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-income",
              accountId: "account-1",
              postedDate: "2026-04-01",
              amountMinor: 1_000_00,
            }),
          );

          const points = await repository.computeFinanceTrend(
            { from: "2026-04-01", to: "2026-04-30" },
            "month",
          );
          expect(points).toEqual([
            { periodKey: "2026-04", incomeMinor: 1_000_00, expenseMinor: 0, netMinor: 1_000_00 },
          ]);
        });

        it("computeFinanceMonthOverMonth compares two ranges per category", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-current",
              accountId: "account-1",
              postedDate: "2026-04-05",
              amountMinor: -100_00,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-previous",
              accountId: "account-1",
              postedDate: "2026-03-05",
              amountMinor: -30_00,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );

          const rows = await repository.computeFinanceMonthOverMonth(
            { from: "2026-04-01", to: "2026-04-30" },
            { from: "2026-03-01", to: "2026-03-31" },
            "category",
          );
          const groceries = rows.find((row) => row.key === "fincat:alimentation.epicerie");
          expect(groceries).toMatchObject({
            currentMinor: 100_00,
            previousMinor: 30_00,
            deltaMinor: 70_00,
          });
        });

        it("detectFinanceRecurringSeries finds a monthly subscription and preserves confirmation on re-detection", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          for (const postedDate of ["2026-01-15", "2026-02-15", "2026-03-15", "2026-04-15"]) {
            await repository.saveFinanceTransaction(
              buildFinanceTransaction({
                id: `txn-${postedDate}`,
                accountId: "account-1",
                postedDate,
                amountMinor: -15_99,
                merchantKey: "NETFLIX",
              }),
            );
          }

          await repository.detectFinanceRecurringSeries();
          const series = await repository.listFinanceRecurringSeries();
          const netflix = series.find((s) => s.merchantKey === "NETFLIX");
          expect(netflix?.cadence).toBe("monthly");
          expect(netflix?.nextExpectedDate).toBe("2026-05-15");

          const confirmed = await repository.saveFinanceRecurringSeries({
            ...netflix!,
            confirmedByUser: true,
          });

          await repository.detectFinanceRecurringSeries();
          const afterRedetection = await repository.listFinanceRecurringSeries();
          const stillThere = afterRedetection.find((s) => s.id === confirmed.id);
          expect(stillThere).toBeDefined();
          expect(stillThere?.confirmedByUser).toBe(true);
        });

        it("detectFinanceRecurringSeries skips transfers", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          for (const postedDate of ["2026-01-01", "2026-02-01", "2026-03-01"]) {
            await repository.saveFinanceTransaction(
              buildFinanceTransaction({
                id: `transfer-${postedDate}`,
                accountId: "account-1",
                postedDate,
                amountMinor: -50_000_00,
                merchantKey: "PAIEMENT",
                isTransfer: true,
              }),
            );
            await repository.saveFinanceTransaction(
              buildFinanceTransaction({
                id: `gym-${postedDate}`,
                accountId: "account-1",
                postedDate,
                amountMinor: -30_00,
                merchantKey: "GYM",
              }),
            );
          }

          await repository.detectFinanceRecurringSeries();
          const series = await repository.listFinanceRecurringSeries();
          expect(series.map((item) => item.merchantKey)).toEqual(["GYM"]);
        });

        it("undoing the import behind an unconfirmed series removes the series", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          const summary = await repository.importFinanceTransactions({
            accountId: "account-1",
            profileId: null,
            fileName: "netflix.csv",
            fileHash: "hash-recurring-undo",
            rows: ["2026-01-01", "2026-02-01", "2026-03-01"].map((postedDate) =>
              importRow({
                accountId: "account-1",
                postedDate,
                descriptionRaw: "NETFLIX",
                merchantKey: "NETFLIX",
                amountMinor: -15_99,
              }),
            ),
          });
          expect(await repository.listFinanceRecurringSeries()).toHaveLength(1);

          await repository.undoFinanceImportBatch(summary.batchId);

          expect(await repository.listFinanceRecurringSeries()).toEqual([]);
        });

        it("detectFinanceRecurringSeries persists an integer expected_amount_minor for an even occurrence count", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          // Sorted amounts [-1002, -1001, -1000, -1000]; the raw median is the
          // fractional -1000.5 — must round to an integer before it reaches
          // the INTEGER `expected_amount_minor` column.
          const amountsByDate: Record<string, number> = {
            "2026-01-15": -1002,
            "2026-02-15": -1001,
            "2026-03-15": -1000,
            "2026-04-15": -1000,
          };
          for (const [postedDate, amountMinor] of Object.entries(amountsByDate)) {
            await repository.saveFinanceTransaction(
              buildFinanceTransaction({
                id: `txn-${postedDate}`,
                accountId: "account-1",
                postedDate,
                amountMinor,
                merchantKey: "GYM",
              }),
            );
          }

          await repository.detectFinanceRecurringSeries();
          const series = await repository.listFinanceRecurringSeries();
          const gym = series.find((s) => s.merchantKey === "GYM");
          expect(gym?.expectedAmountMinor).toBe(-1001);
          expect(Number.isInteger(gym?.expectedAmountMinor)).toBe(true);
          expect(typeof gym?.expectedAmountMinor).toBe("number");
        });

        it("snapshotFinanceAccountBalances is idempotent per day and feeds the net-worth history", async () => {
          const repository = await factory();
          const checking = await repository.saveFinanceAccount(
            account({ id: "account-checking", openingBalanceMinor: 100_00 }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-1",
              accountId: checking.id,
              postedDate: "2026-01-05",
              amountMinor: 50_00,
            }),
          );

          const firstCount = await repository.snapshotFinanceAccountBalances("2026-01-10");
          const secondCount = await repository.snapshotFinanceAccountBalances("2026-01-10");
          expect(firstCount).toBe(secondCount);

          const snapshots = await repository.listFinanceAccountBalanceSnapshots(checking.id);
          expect(snapshots).toHaveLength(1);
          expect(snapshots[0]).toMatchObject({
            accountId: checking.id,
            asOfDate: "2026-01-10",
            balanceMinor: 150_00,
            source: "derived",
          });

          const history = await repository.listFinanceNetWorthHistory();
          expect(history).toEqual([{ asOfDate: "2026-01-10", netWorthMinor: 150_00 }]);
        });

        it("applyFinanceStatementBalance re-bases the opening balance and records a statement snapshot", async () => {
          const repository = await factory();
          const checking = await repository.saveFinanceAccount(
            account({ id: "account-checking", openingBalanceMinor: 10_00 }),
          );
          for (const [id, postedDate, amountMinor] of [
            ["txn-before", "2026-03-10", -40_00],
            ["txn-on", "2026-03-31", 100_00],
            ["txn-after", "2026-04-02", -25_00],
          ] as const) {
            await repository.saveFinanceTransaction(
              buildFinanceTransaction({ id, accountId: checking.id, postedDate, amountMinor }),
            );
          }

          const result = await repository.applyFinanceStatementBalance({
            accountId: checking.id,
            statementDate: "2026-03-31",
            balanceMinor: 1_000_00,
          });

          // 1 000.00 at the statement date = opening + (-40 + 100) -> opening 940.00
          expect(result.account.openingBalanceMinor).toBe(940_00);
          expect(result.previousOpeningBalanceMinor).toBe(10_00);
          expect(result.previousDerivedBalanceMinor).toBe(10_00 + 35_00);
          // The later transaction keeps flowing on top of the statement.
          expect(result.derivedBalanceMinor).toBe(1_000_00 - 25_00);

          const snapshots = await repository.listFinanceAccountBalanceSnapshots(checking.id);
          expect(snapshots).toEqual([
            expect.objectContaining({
              asOfDate: "2026-03-31",
              balanceMinor: 1_000_00,
              source: "statement",
            }),
          ]);

          // The daily derived snapshot never downgrades or distorts that day's statement point.
          await repository.snapshotFinanceAccountBalances("2026-03-31");
          const after = await repository.listFinanceAccountBalanceSnapshots(checking.id);
          expect(after).toHaveLength(1);
          expect(after[0]).toMatchObject({ balanceMinor: 1_000_00, source: "statement" });

          // Transactions are untouched and a re-apply is idempotent.
          const again = await repository.applyFinanceStatementBalance({
            accountId: checking.id,
            statementDate: "2026-03-31",
            balanceMinor: 1_000_00,
          });
          expect(again.account.openingBalanceMinor).toBe(940_00);
        });

        it("a statement stays the anchor when transactions are later saved, imported or undone", async () => {
          const repository = await factory();
          const card = await repository.saveFinanceAccount(
            account({ id: "account-card", type: "credit_card" }),
          );
          await repository.applyFinanceStatementBalance({
            accountId: card.id,
            statementDate: "2026-03-31",
            balanceMinor: -1_046_17,
          });
          const balanceAt = async (asOf: string) => {
            const [saved] = (await repository.listFinanceAccounts({ includeClosed: true })).filter(
              (candidate) => candidate.id === card.id,
            );
            const transactions = await repository.listFinanceTransactions({});
            return transactions
              .filter((txn) => txn.accountId === card.id && txn.postedDate <= asOf)
              .reduce((sum, txn) => sum + txn.amountMinor, saved.openingBalanceMinor);
          };

          // A transaction saved after the fact, dated inside the statement period.
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-late",
              accountId: card.id,
              postedDate: "2026-03-15",
              amountMinor: -200_00,
            }),
          );
          expect(await balanceAt("2026-03-31")).toBe(-1_046_17);

          // An import that includes in-period and post-statement rows.
          const summary = await repository.importFinanceTransactions({
            accountId: card.id,
            profileId: null,
            fileName: "late.csv",
            fileHash: "hash-late",
            rows: [
              importRow({ accountId: card.id, postedDate: "2026-03-20", amountMinor: -50_00 }),
              importRow({
                accountId: card.id,
                postedDate: "2026-04-05",
                amountMinor: -30_00,
                merchantKey: "AFTER",
              }),
            ],
          });
          expect(await balanceAt("2026-03-31")).toBe(-1_046_17);
          expect(await balanceAt("2026-12-31")).toBe(-1_046_17 - 30_00);

          // Undoing the batch removes rows the opening had absorbed; the anchor re-holds.
          await repository.undoFinanceImportBatch(summary.batchId);
          expect(await balanceAt("2026-03-31")).toBe(-1_046_17);
          expect(await balanceAt("2026-12-31")).toBe(-1_046_17);
        });

        it("keeps the statement figure through a same-day derived snapshot and replaces older statements", async () => {
          const repository = await factory();
          const checking = await repository.saveFinanceAccount(account({ id: "account-checking" }));
          const today = getTodayDate();
          await repository.applyFinanceStatementBalance({
            accountId: checking.id,
            statementDate: "2026-02-28",
            balanceMinor: 500_00,
          });
          await repository.applyFinanceStatementBalance({
            accountId: checking.id,
            statementDate: today,
            balanceMinor: 900_00,
          });
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-in-period",
              accountId: checking.id,
              postedDate: today,
              amountMinor: 10_00,
            }),
          );
          await repository.snapshotFinanceAccountBalances(today);

          const snapshots = await repository.listFinanceAccountBalanceSnapshots(checking.id);
          expect(snapshots.filter((snapshot) => snapshot.source === "statement")).toEqual([
            expect.objectContaining({ asOfDate: today, balanceMinor: 900_00 }),
          ]);
          const [saved] = await repository.listFinanceAccounts({ includeClosed: true });
          expect(saved.openingBalanceMinor).toBe(890_00);
        });

        it("a hand-edited opening balance supersedes the statement anchor", async () => {
          const repository = await factory();
          const checking = await repository.saveFinanceAccount(account({ id: "account-checking" }));
          await repository.applyFinanceStatementBalance({
            accountId: checking.id,
            statementDate: "2026-03-31",
            balanceMinor: 100_00,
          });
          const [applied] = await repository.listFinanceAccounts({ includeClosed: true });
          await repository.saveFinanceAccount({ ...applied, openingBalanceMinor: 7_00 });
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-1",
              accountId: checking.id,
              postedDate: "2026-03-01",
              amountMinor: 1_00,
            }),
          );
          const [after] = await repository.listFinanceAccounts({ includeClosed: true });
          expect(after.openingBalanceMinor).toBe(7_00);
          const snapshots = await repository.listFinanceAccountBalanceSnapshots(checking.id);
          expect(snapshots.some((snapshot) => snapshot.source === "statement")).toBe(false);
        });

        it("applyFinanceStatementBalance validates its input", async () => {
          const repository = await factory();
          const checking = await repository.saveFinanceAccount(account({ id: "account-checking" }));
          await expect(
            repository.applyFinanceStatementBalance({
              accountId: "missing",
              statementDate: "2026-03-31",
              balanceMinor: 1,
            }),
          ).rejects.toThrow(/not found/);
          await expect(
            repository.applyFinanceStatementBalance({
              accountId: checking.id,
              statementDate: "03/31/2026",
              balanceMinor: 1,
            }),
          ).rejects.toThrow(/invalid statement date/);
          await expect(
            repository.applyFinanceStatementBalance({
              accountId: checking.id,
              statementDate: "2026-03-31",
              balanceMinor: 1.5,
            }),
          ).rejects.toThrow(/integer/);
        });

        it("importFinanceTransactions runs recurring detection inside the import transaction", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));

          const rows = ["2026-01-10", "2026-02-10", "2026-03-10"].map((postedDate) =>
            importRow({
              accountId: "account-1",
              postedDate,
              merchantKey: "GYM",
              amountMinor: -50_00,
            }),
          );
          await repository.importFinanceTransactions({
            accountId: "account-1",
            profileId: null,
            fileName: "gym.csv",
            fileHash: "hash-gym",
            rows,
          });

          const series = await repository.listFinanceRecurringSeries();
          expect(series.some((s) => s.merchantKey === "GYM")).toBe(true);
        });
      });

      describe("forecasting and alerts (Phase 7)", () => {
        it("buildFinanceSnapshot carries today's budget state and on-budget accounts", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          const today = getTodayDate();
          const monthKey = today.slice(0, 7);
          await repository.setFinanceBudgetAssignment(
            monthKey,
            "fincat:alimentation.epicerie",
            10_000,
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-1",
              accountId: "account-1",
              postedDate: today,
              amountMinor: -2_000,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );

          const snapshot = await repository.buildFinanceSnapshot(today);
          expect(snapshot.today).toBe(today);
          expect(snapshot.monthKey).toBe(monthKey);
          expect(snapshot.accounts.some((a) => a.id === "account-1")).toBe(true);
          const category = snapshot.budgetState.categories.find(
            (c) => c.categoryId === "fincat:alimentation.epicerie",
          );
          expect(category?.assignedMinor).toBe(10_000);
          expect(category?.activityMinor).toBe(-2_000);
        });

        it("computeFinanceForecast produces an envelope entry and an alert once an envelope is exhausted", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          const today = getTodayDate();
          const monthKey = today.slice(0, 7);
          await repository.setFinanceBudgetAssignment(
            monthKey,
            "fincat:alimentation.epicerie",
            5_000,
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-1",
              accountId: "account-1",
              postedDate: today,
              amountMinor: -5_000,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );

          const { forecast, alerts } = await repository.computeFinanceForecast(today);
          const envelope = forecast.envelopes.find(
            (e) => e.categoryId === "fincat:alimentation.epicerie",
          );
          expect(envelope?.spentMinor).toBe(5_000);
          expect(envelope?.status).toBe("exhausted");
          expect(
            alerts.some(
              (a) =>
                a.kind === "envelope_exhausted" && a.categoryId === "fincat:alimentation.epicerie",
            ),
          ).toBe(true);
        });

        it("does not count future-dated transactions as spending already done", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.seedFinanceDefaultCategories();
          await repository.setFinanceBudgetAssignment(
            "2026-03",
            "fincat:alimentation.epicerie",
            25_000,
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-future",
              accountId: "account-1",
              postedDate: "2026-03-20",
              amountMinor: -10_000,
              categoryId: "fincat:alimentation.epicerie",
            }),
          );

          const { forecast } = await repository.computeFinanceForecast("2026-03-10");
          const envelope = forecast.envelopes.find(
            (e) => e.categoryId === "fincat:alimentation.epicerie",
          );
          expect(envelope?.spentMinor).toBe(0);
          expect(envelope?.currentPaceMinor).toBe(0);
          expect(envelope?.status).toBe("on_track");
          expect(envelope?.runoutDate).toBeNull();
        });

        it("scopes snapshot and forecast values to the configured base currency", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(
            account({ id: "cad", currency: "CAD", openingBalanceMinor: 10_000 }),
          );
          await repository.saveFinanceAccount(
            account({ id: "jpy", currency: "JPY", openingBalanceMinor: 900_000 }),
          );
          await repository.seedFinanceDefaultCategories();
          await repository.setFinanceBudgetAssignment(
            "2026-03",
            "fincat:alimentation.epicerie",
            10_000,
          );
          const recurring = (id: string, accountId: string, amountMinor: number) =>
            repository.saveFinanceRecurringSeries({
              id,
              merchantKey: id,
              accountId,
              categoryId: "fincat:alimentation.epicerie",
              cadence: "monthly",
              expectedAmountMinor: amountMinor,
              amountToleranceMinor: 100,
              dayOfMonth: 12,
              lastSeenDate: "2026-02-12",
              nextExpectedDate: "2026-03-12",
              occurrenceCount: 3,
              status: "active",
              confirmedByUser: true,
              createdAt: "2026-03-01T00:00:00.000Z",
              updatedAt: "2026-03-01T00:00:00.000Z",
            });
          await recurring("cad-bill", "cad", -1_000);
          await recurring("jpy-bill", "jpy", -500_000);

          const cadSnapshot = await repository.buildFinanceSnapshot("2026-03-10");
          const { forecast: cadForecast } = await repository.computeFinanceForecast("2026-03-10");
          expect(cadSnapshot.accounts.map((entry) => entry.id)).toEqual(["cad"]);
          expect(cadSnapshot.recurringSeries.map((entry) => entry.accountId)).toEqual(["cad"]);
          expect(cadSnapshot.budgetState.onBudgetBalanceMinor).toBe(10_000);
          expect(cadForecast.cashRunoutDate).toBeNull();
          expect(
            cadForecast.envelopes.find(
              (entry) => entry.categoryId === "fincat:alimentation.epicerie",
            )?.knownUpcomingMinor,
          ).toBe(1_000);

          const settings = await repository.getSettings();
          await repository.saveSettings({ ...settings, financeBaseCurrency: "JPY" });
          const jpySnapshot = await repository.buildFinanceSnapshot("2026-03-10");
          const { forecast: jpyForecast } = await repository.computeFinanceForecast("2026-03-10");
          expect(jpySnapshot.accounts.map((entry) => entry.id)).toEqual(["jpy"]);
          expect(jpySnapshot.recurringSeries.map((entry) => entry.accountId)).toEqual(["jpy"]);
          expect(jpySnapshot.budgetState.onBudgetBalanceMinor).toBe(900_000);
          expect(jpyForecast.cashRunoutDate).toBe("2026-04-12");
          expect(
            jpyForecast.envelopes.find(
              (entry) => entry.categoryId === "fincat:alimentation.epicerie",
            )?.knownUpcomingMinor,
          ).toBe(500_000);
        });

        it("ignores recurring series on off-budget accounts", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(
            account({ id: "account-1", openingBalanceMinor: 100_000 }),
          );
          await repository.saveFinanceAccount(
            account({ id: "account-off", name: "Hors budget", onBudget: false }),
          );
          await repository.seedFinanceDefaultCategories();
          await repository.setFinanceBudgetAssignment(
            "2026-03",
            "fincat:alimentation.epicerie",
            50_000,
          );
          await repository.saveFinanceRecurringSeries({
            id: "series-off",
            merchantKey: "LOAN",
            accountId: "account-off",
            categoryId: "fincat:alimentation.epicerie",
            cadence: "monthly",
            expectedAmountMinor: -200_000,
            amountToleranceMinor: 100,
            dayOfMonth: 12,
            lastSeenDate: "2026-02-12",
            nextExpectedDate: "2026-03-12",
            occurrenceCount: 3,
            status: "active",
            confirmedByUser: true,
            createdAt: "2026-03-01T00:00:00.000Z",
            updatedAt: "2026-03-01T00:00:00.000Z",
          });

          const snapshot = await repository.buildFinanceSnapshot("2026-03-10");
          const { forecast, alerts } = await repository.computeFinanceForecast("2026-03-10");
          expect(snapshot.recurringSeries).toEqual([]);
          expect(forecast.cashRunoutDate).toBeNull();
          const envelope = forecast.envelopes.find(
            (e) => e.categoryId === "fincat:alimentation.epicerie",
          );
          expect(envelope?.knownUpcomingMinor).toBe(0);
          expect(alerts).toEqual([]);
        });

        it("rate-limits the alert notification ledger once per day per key", async () => {
          const repository = await factory();
          const today = getTodayDate();

          expect(await repository.listNotifiedFinanceAlertKeys(today)).toEqual([]);
          await repository.recordFinanceAlertNotifications(today, [
            "envelope_exhausted:cat:2026-03",
          ]);
          expect(await repository.listNotifiedFinanceAlertKeys(today)).toEqual([
            "envelope_exhausted:cat:2026-03",
          ]);

          // Recording the same key again on the same day stays idempotent (no duplicates).
          await repository.recordFinanceAlertNotifications(today, [
            "envelope_exhausted:cat:2026-03",
          ]);
          expect(await repository.listNotifiedFinanceAlertKeys(today)).toEqual([
            "envelope_exhausted:cat:2026-03",
          ]);

          // A different day's ledger is independent.
          expect(await repository.listNotifiedFinanceAlertKeys("2000-01-01")).toEqual([]);
        });
      });

      describe("AI categorization (Phase 8)", () => {
        it("lists an unknown merchant only while it has no pending suggestion and no real category", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "txn-1", merchantKey: "MARCHAND INCONNU" }),
          );

          const groups = await repository.listFinanceUnknownMerchants();
          expect(groups).toEqual([
            expect.objectContaining({ merchantKey: "MARCHAND INCONNU", occurrenceCount: 1 }),
          ]);

          await repository.applyFinanceCategorizationResults({
            results: [
              {
                merchantKey: "MARCHAND INCONNU",
                categoryId: "fincat:alimentation.epicerie",
                confidence: 0.5,
                rationale: "Test",
              },
            ],
            merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
            transactionIds: ["txn-1"],
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            autoApply: false,
            autoApplyMinConfidence: 0.9,
          });

          // Now has a pending suggestion — no longer "unknown".
          await expect(repository.listFinanceUnknownMerchants()).resolves.toEqual([]);
        });

        it("reports the sample currency and never mixes currencies in the amount sample", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "cad-1", merchantKey: "CAFE", amountMinor: -500 }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "cad-2", merchantKey: "CAFE", amountMinor: -700 }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "jpy-1",
              merchantKey: "CAFE",
              amountMinor: -90_000,
              currency: "JPY",
            }),
          );

          const [group] = await repository.listFinanceUnknownMerchants();
          expect(group.currency).toBe("CAD");
          expect(group.occurrenceCount).toBe(3);
          expect(group.amountMinorSample).toBeLessThan(1_000);
        });

        it("remembers an auto-applied AI category so the next import resolves it without the model", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "txn-1", merchantKey: "MARCHAND INCONNU" }),
          );

          await repository.applyFinanceCategorizationResults({
            results: [
              {
                merchantKey: "MARCHAND INCONNU",
                categoryId: "fincat:alimentation.epicerie",
                confidence: 0.92,
                rationale: "Semble etre une epicerie.",
              },
            ],
            merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
            transactionIds: ["txn-1"],
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            autoApply: true,
            autoApplyMinConfidence: 0.9,
          });

          await expect(repository.listFinanceMerchantMemory()).resolves.toEqual([
            expect.objectContaining({
              merchantKey: "MARCHAND INCONNU",
              accountId: "",
              categoryId: "fincat:alimentation.epicerie",
              source: "auto_confirm",
            }),
          ]);

          await repository.importFinanceTransactions({
            accountId: "account-1",
            profileId: null,
            fileName: "next.csv",
            fileHash: "hash-next",
            rows: [
              importRow({
                accountId: "account-1",
                amountMinor: -1500,
                postedDate: "2026-05-02",
                descriptionRaw: "MARCHAND INCONNU",
                merchantKey: "MARCHAND INCONNU",
              }),
            ],
          });
          const imported = (await repository.listFinanceTransactions({})).find(
            (t) => t.importBatchId !== null,
          );
          expect(imported).toMatchObject({
            categoryId: "fincat:alimentation.epicerie",
            categorySource: "memory",
          });
        });

        it("writes a pending ai-origin suggestion with rationale/model/promptVersion, but does not auto-apply below threshold", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "txn-1", merchantKey: "MARCHAND INCONNU" }),
          );

          const outcome = await repository.applyFinanceCategorizationResults({
            results: [
              {
                merchantKey: "MARCHAND INCONNU",
                categoryId: "fincat:alimentation.epicerie",
                confidence: 0.6,
                rationale: "Semble etre une epicerie.",
              },
            ],
            merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
            transactionIds: ["txn-1"],
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            autoApply: true,
            autoApplyMinConfidence: 0.9,
          });

          expect(outcome).toEqual({
            suggestionsCreated: 1,
            autoApplied: 0,
            suppressedDismissed: 0,
          });

          const [suggestion] = await repository.listFinanceCategorySuggestions("pending");
          expect(suggestion).toMatchObject({
            origin: "ai",
            suggestedCategoryId: "fincat:alimentation.epicerie",
            confidence: 0.6,
            rationale: "Semble etre une epicerie.",
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            status: "pending",
          });

          await expect(repository.getFinanceTransaction("txn-1")).resolves.toMatchObject({
            categoryId: "fincat:non-categorise",
            categorySource: "default",
          });
        });

        for (const autoApply of [false, true]) {
          it(`leaves siblings with a pending suggestion or outside the request untouched (autoApply=${autoApply})`, async () => {
            const repository = await factory();
            await repository.saveFinanceAccount(account({ id: "account-1" }));
            for (const id of ["txn-old", "txn-new", "txn-late"]) {
              await repository.saveFinanceTransaction(
                buildFinanceTransaction({ id, merchantKey: "MARCHAND INCONNU" }),
              );
            }
            // `txn-old` already carries a pending suggestion (e.g. from the seed or memory stage).
            await repository.applyFinanceCategorizationResults({
              results: [
                {
                  merchantKey: "MARCHAND INCONNU",
                  categoryId: "fincat:transport.essence",
                  confidence: 0.5,
                  rationale: "Existing",
                },
              ],
              merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
              transactionIds: ["txn-old"],
              model: "old-model",
              promptVersion: "finance_categorization.v1",
              autoApply: false,
              autoApplyMinConfidence: 0.9,
            });

            // `txn-late` appeared after the request was built, so it is not in `transactionIds`.
            const outcome = await repository.applyFinanceCategorizationResults({
              results: [
                {
                  merchantKey: "MARCHAND INCONNU",
                  categoryId: "fincat:alimentation.epicerie",
                  confidence: 0.95,
                  rationale: "New",
                },
              ],
              merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
              transactionIds: ["txn-old", "txn-new"],
              model: "new-model",
              promptVersion: "finance_categorization.v1",
              autoApply,
              autoApplyMinConfidence: 0.9,
            });

            expect(outcome.suggestionsCreated).toBe(1);
            expect(outcome.autoApplied).toBe(autoApply ? 1 : 0);
            const pending = await repository.listFinanceCategorySuggestions("pending");
            const byTransaction = new Map(pending.map((entry) => [entry.transactionId, entry]));
            expect(byTransaction.get("txn-old")).toMatchObject({
              suggestedCategoryId: "fincat:transport.essence",
              model: "old-model",
            });
            expect(byTransaction.has("txn-late")).toBe(false);
            expect(byTransaction.has("txn-new")).toBe(!autoApply);
            await expect(repository.getFinanceTransaction("txn-old")).resolves.toMatchObject({
              categoryId: "fincat:non-categorise",
            });
            await expect(repository.getFinanceTransaction("txn-late")).resolves.toMatchObject({
              categoryId: "fincat:non-categorise",
            });
            await expect(repository.getFinanceTransaction("txn-new")).resolves.toMatchObject({
              categorySource: autoApply ? "ai" : "default",
            });
          });
        }

        it("auto-applies and accepts the suggestion when confidence meets the threshold", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "txn-1", merchantKey: "MARCHAND INCONNU" }),
          );

          const outcome = await repository.applyFinanceCategorizationResults({
            results: [
              {
                merchantKey: "MARCHAND INCONNU",
                categoryId: "fincat:alimentation.epicerie",
                confidence: 0.95,
                rationale: "Tres probable.",
              },
            ],
            merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
            transactionIds: ["txn-1"],
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            autoApply: true,
            autoApplyMinConfidence: 0.9,
          });

          expect(outcome).toEqual({
            suggestionsCreated: 1,
            autoApplied: 1,
            suppressedDismissed: 0,
          });

          await expect(repository.getFinanceTransaction("txn-1")).resolves.toMatchObject({
            categoryId: "fincat:alimentation.epicerie",
            categorySource: "ai",
            categoryConfidence: 0.95,
          });

          const [suggestion] = await repository.listFinanceCategorySuggestions();
          expect(suggestion.status).toBe("accepted");
        });

        it("never overwrites a user-set category, even when the merchant key matches", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({
              id: "txn-1",
              merchantKey: "MARCHAND INCONNU",
              categoryId: "fincat:transport.essence",
              categorySource: "user",
            }),
          );

          const outcome = await repository.applyFinanceCategorizationResults({
            results: [
              {
                merchantKey: "MARCHAND INCONNU",
                categoryId: "fincat:alimentation.epicerie",
                confidence: 0.99,
                rationale: "Tres probable.",
              },
            ],
            merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
            transactionIds: ["txn-1"],
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            autoApply: true,
            autoApplyMinConfidence: 0.9,
          });

          expect(outcome).toEqual({
            suggestionsCreated: 0,
            autoApplied: 0,
            suppressedDismissed: 0,
          });
          await expect(repository.getFinanceTransaction("txn-1")).resolves.toMatchObject({
            categoryId: "fincat:transport.essence",
            categorySource: "user",
          });
        });

        it("honors the 90-day dismissed-pair suppression for AI suggestions", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "txn-1", merchantKey: "MARCHAND INCONNU" }),
          );

          const dismissed = await repository.saveFinanceCategorySuggestions([
            {
              id: "",
              transactionId: "txn-1",
              merchantKey: "MARCHAND INCONNU",
              suggestedCategoryId: "fincat:alimentation.epicerie",
              confidence: 0.6,
              origin: "ai",
              rationale: null,
              model: null,
              promptVersion: null,
              status: "pending",
              decidedAt: null,
              createdAt: "",
            },
          ]);
          await repository.decideFinanceCategorySuggestion(dismissed[0].id, {
            status: "dismissed",
          });

          const outcome = await repository.applyFinanceCategorizationResults({
            results: [
              {
                merchantKey: "MARCHAND INCONNU",
                categoryId: "fincat:alimentation.epicerie",
                confidence: 0.95,
                rationale: "Tres probable.",
              },
            ],
            merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
            transactionIds: ["txn-1"],
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            autoApply: true,
            autoApplyMinConfidence: 0.9,
          });

          expect(outcome).toEqual({
            suggestionsCreated: 0,
            autoApplied: 0,
            suppressedDismissed: 1,
          });
        });

        it("applies to every pending transaction sharing the merchant key", async () => {
          const repository = await factory();
          await repository.saveFinanceAccount(account({ id: "account-1" }));
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "txn-1", merchantKey: "MARCHAND INCONNU" }),
          );
          await repository.saveFinanceTransaction(
            buildFinanceTransaction({ id: "txn-2", merchantKey: "MARCHAND INCONNU" }),
          );

          const outcome = await repository.applyFinanceCategorizationResults({
            results: [
              {
                merchantKey: "MARCHAND INCONNU",
                categoryId: "fincat:alimentation.epicerie",
                confidence: 0.95,
                rationale: "Tres probable.",
              },
            ],
            merchantKeyMap: { "MARCHAND INCONNU": ["MARCHAND INCONNU"] },
            transactionIds: ["txn-1", "txn-2"],
            model: "test-model",
            promptVersion: "finance_categorization.v1",
            autoApply: true,
            autoApplyMinConfidence: 0.9,
          });

          expect(outcome).toEqual({
            suggestionsCreated: 2,
            autoApplied: 2,
            suppressedDismissed: 0,
          });
        });
      });
    });

    describe("multi-device sync foundation", () => {
      const DEVICE = "dev:0b9c7c1e-6a3f-4b8e-9d2a-1f2e3d4c5b6a";

      it("implements every sync method (repository parity)", async () => {
        const repository = await factory();
        expect(typeof repository.getSyncStatus).toBe("function");
        expect(typeof repository.ensureSyncIdentity).toBe("function");
        expect(typeof repository.enableSyncCapture).toBe("function");
        expect(typeof repository.continueSyncCaptureBackfill).toBe("function");
        expect(typeof repository.listSyncChanges).toBe("function");
        expect(typeof repository.applySyncBundle).toBe("function");
        expect(typeof repository.recordSyncPeerApplied).toBe("function");
        expect(typeof repository.markSyncPublished).toBe("function");
        expect(typeof repository.queueSyncRepublish).toBe("function");
        expect(typeof repository.readSyncPublishCounters).toBe("function");
        expect(typeof repository.readSyncSnapshot).toBe("function");
        expect(typeof repository.recordSyncFirstMergeBackup).toBe("function");
      });

      const PEER = "dev:7d1e2c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f";
      const SHA_A = "a".repeat(64);
      const SHA_B = "b".repeat(64);

      it("records what was taken from a peer only where sync is supported", async () => {
        const repository = await factory();
        const supported = (await repository.getSyncStatus()).supported;
        const input = {
          peerId: PEER,
          peerName: "Maison",
          manifest: { schemaVersion: 43 },
          appliedShaByDomain: { gtd: SHA_A },
          syncedAt: "2026-10-01T12:00:00.000Z",
        };
        if (!supported) {
          await expect(repository.recordSyncPeerApplied(input)).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.markSyncPublished(1)).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.queueSyncRepublish()).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.readSyncPublishCounters()).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.readSyncSnapshot("gtd")).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.recordSyncFirstMergeBackup("/backups/first.db")).rejects.toThrow(
            /unavailable in browser preview/,
          );
          return;
        }
        await repository.recordSyncPeerApplied(input);
        // Another domain later: the earlier hash is kept, the manifest and time are replaced.
        await repository.recordSyncPeerApplied({
          ...input,
          manifest: null,
          appliedShaByDomain: { personal: SHA_B },
          syncedAt: "2026-10-02T12:00:00.000Z",
        });
        await repository.recordSyncPeerApplied({
          ...input,
          appliedShaByDomain: { gtd: SHA_B },
          syncedAt: "2026-10-03T12:00:00.000Z",
        });
        const status = await repository.getSyncStatus();
        expect(status.supported && status.peers).toEqual([
          {
            peerId: PEER,
            peerName: "Maison",
            lastManifest: { schemaVersion: 43 },
            lastSyncedAt: "2026-10-03T12:00:00.000Z",
            lastAppliedShaByDomain: { gtd: SHA_B, personal: SHA_B },
          },
        ]);
        // A null contact time keeps the stored one.
        await repository.recordSyncPeerApplied({
          ...input,
          appliedShaByDomain: { finance: SHA_A },
          syncedAt: null,
        });
        const kept = await repository.getSyncStatus();
        expect(kept.supported && kept.peers[0]?.lastSyncedAt).toBe("2026-10-03T12:00:00.000Z");
        expect(kept.supported && kept.peers[0]?.lastAppliedShaByDomain.finance).toBe(SHA_A);
        await expect(
          repository.recordSyncPeerApplied({ ...input, peerId: "not-a-device" }),
        ).rejects.toThrow(/Invalid device id/);
        await expect(
          repository.recordSyncPeerApplied({ ...input, appliedShaByDomain: { calendar: SHA_A } }),
        ).rejects.toThrow(/unknown sync domain/);
        await expect(
          repository.recordSyncPeerApplied({ ...input, appliedShaByDomain: { gtd: "nope" } }),
        ).rejects.toThrow(/SHA-256/);
      });

      it("marks changes as published by compare-and-set against the change counter", async () => {
        const repository = await factory();
        const supported = (await repository.getSyncStatus()).supported;
        if (!supported) return;
        await expect(repository.markSyncPublished(0)).rejects.toThrow(
          /identity has not been created/,
        );
        await repository.ensureSyncIdentity({ deviceId: DEVICE, deviceName: "Laptop" });
        await repository.enableSyncCapture();
        await repository.createTask({ id: "task-1", title: "Un", bucket: "inbox" });
        const read = await repository.getSyncStatus();
        if (!read.supported) throw new Error("expected a supported store");
        expect(read.pendingChanges).toBeGreaterThan(0);

        // An edit made after the counter was read stays pending.
        await repository.createTask({ id: "task-2", title: "Deux", bucket: "inbox" });
        const marked = await repository.markSyncPublished(read.changeCounter);
        expect(marked).toEqual({ lastPublishCounter: read.changeCounter, advanced: true });
        const after = await repository.getSyncStatus();
        expect(after.supported && after.pendingChanges).toBeGreaterThan(0);

        // Never backwards, never past the counter, never twice.
        await expect(repository.markSyncPublished(read.changeCounter)).resolves.toEqual({
          lastPublishCounter: read.changeCounter,
          advanced: false,
        });
        await expect(repository.markSyncPublished(0)).resolves.toMatchObject({ advanced: false });
        const counter = after.supported ? after.changeCounter : 0;
        await expect(repository.markSyncPublished(counter + 5)).resolves.toMatchObject({
          advanced: false,
        });
        await expect(repository.markSyncPublished(counter)).resolves.toEqual({
          lastPublishCounter: counter,
          advanced: true,
        });
        const clean = await repository.getSyncStatus();
        expect(clean.supported && clean.pendingChanges).toBe(0);
        await expect(repository.markSyncPublished(-1)).rejects.toThrow(/Invalid change counter/);

        // The committed counters, and a change set read together with the counter it covers.
        const counters = await repository.readSyncPublishCounters();
        expect(counters).toMatchObject({
          changeCounter: after.supported ? after.changeCounter : -1,
          lastPublishCounter: after.supported ? after.changeCounter : -1,
        });
        // Per-domain counters never pass the global one; both tasks above changed `gtd` last.
        expect(counters?.domainChangedAt.gtd).toBe(counters?.changeCounter);
        for (const domain of ["gtd", "personal", "finance"] as const) {
          expect(counters?.domainChangedAt[domain]).toBeLessThanOrEqual(
            counters?.changeCounter ?? 0,
          );
        }
        await repository.createTask({ id: "task-3", title: "Trois", bucket: "inbox" });
        const snapshot = await repository.readSyncSnapshot("gtd");
        const moved = await repository.readSyncPublishCounters();
        expect(snapshot.changeCounter).toBe(moved?.changeCounter);
        expect(snapshot.changeCounter).toBeGreaterThan(counters?.changeCounter ?? 0);
        expect(snapshot.changeSet.entities.map((entity) => entity.entityId)).toContain("task-3");
        expect(snapshot.changeSet).toEqual(await repository.listSyncChanges("gtd"));
        await expect(repository.readSyncSnapshot("nope" as never)).rejects.toThrow(
          /Unknown sync domain/,
        );

        // A republish request makes everything pending again, without touching any row.
        await expect(repository.queueSyncRepublish()).resolves.toBeUndefined();
        const requeued = await repository.getSyncStatus();
        expect(requeued.supported && requeued.pendingChanges).toBeGreaterThan(0);
        const requeuedCounters = await repository.readSyncPublishCounters();
        for (const domain of ["gtd", "personal", "finance"] as const) {
          expect(requeuedCounters?.domainChangedAt[domain]).toBe(requeuedCounters?.changeCounter);
        }

        // The first-merge backup is remembered once it was taken.
        await expect(repository.recordSyncFirstMergeBackup("  ")).rejects.toThrow(
          /Invalid first-merge backup path/,
        );
        await repository.recordSyncFirstMergeBackup("/backups/first.db");
        const remembered = await repository.getSyncStatus();
        expect(remembered.supported && remembered.firstMergeBackupPath).toBe("/backups/first.db");
        await expect(repository.listTasks({})).resolves.toHaveLength(3);
        await expect(repository.markSyncPublished(1.5)).rejects.toThrow(/Invalid change counter/);
      });

      it("lists and applies change sets only where sync is supported", async () => {
        const repository = await factory();
        const supported = (await repository.getSyncStatus()).supported;
        if (!supported) {
          await expect(repository.listSyncChanges("gtd")).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.applySyncBundle("gtd", {} as never)).rejects.toThrow(
            /unavailable in browser preview/,
          );
          return;
        }
        await expect(repository.listSyncChanges("gtd")).rejects.toThrow(
          /sync identity has not been created/,
        );
        await repository.ensureSyncIdentity({ deviceId: DEVICE, deviceName: "Laptop" });
        await repository.enableSyncCapture();
        await repository.createTask({ id: "task-listed", title: "Listed", bucket: "inbox" });

        const changeSet = await repository.listSyncChanges("gtd");
        expect(changeSet).toMatchObject({ formatVersion: 3, domain: "gtd", deviceId: DEVICE });
        expect(changeSet.entities.map((entity) => entity.entityId)).toContain("task-listed");
        // Its own state is a no-op, and a domain mismatch is refused.
        await expect(repository.applySyncBundle("gtd", changeSet)).resolves.toMatchObject({
          applied: 0,
          tombstonesApplied: 0,
          conflictsLogged: 0,
          hlcAdvanced: false,
        });
        await expect(repository.applySyncBundle("personal", changeSet)).rejects.toThrow(
          /"gtd" domain but "personal" was requested/,
        );
        await expect(repository.listTasks({})).resolves.toHaveLength(1);
      });

      it("enables change capture only where sync is supported, and only after an identity exists", async () => {
        const repository = await factory();
        const supported = (await repository.getSyncStatus()).supported;
        if (!supported) {
          await expect(repository.enableSyncCapture()).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.continueSyncCaptureBackfill()).rejects.toThrow(
            /unavailable in browser preview/,
          );
          await expect(repository.getSyncStatus()).resolves.toEqual({ supported: false });
          return;
        }
        await expect(repository.continueSyncCaptureBackfill()).rejects.toThrow(/not enabled/);
        await expect(repository.enableSyncCapture()).rejects.toThrow(
          /sync identity has not been created/,
        );
        await expect(repository.getSyncStatus()).resolves.toMatchObject({ captureEnabled: false });

        await repository.ensureSyncIdentity({ deviceId: DEVICE, deviceName: "Laptop" });
        await repository.createTask({ id: "task-before", title: "Avant", bucket: "inbox" });
        const first = await repository.enableSyncCapture();
        expect(first.installed).toBe(true);
        expect(first.backfilled).toBeGreaterThan(0);
        await expect(repository.enableSyncCapture()).resolves.toMatchObject({
          installed: false,
          backfilled: 0,
          backfillComplete: true,
          remaining: 0,
        });

        const enabled = await repository.getSyncStatus();
        expect(enabled).toMatchObject({ supported: true, captureEnabled: true });
        const pendingBefore = enabled.supported ? enabled.pendingChanges : 0;
        await repository.createTask({ id: "task-after", title: "Apres", bucket: "inbox" });
        const after = await repository.getSyncStatus();
        // The task and its `task_created` event are both local changes.
        expect(after.supported && after.pendingChanges).toBe(pendingBefore + 2);
        // Capture never changes what the repository returns.
        await expect(repository.listTasks({})).resolves.toHaveLength(2);
      });

      it("reports an unsupported store, or an empty supported one, before any identity exists", async () => {
        const repository = await factory();
        const status = await repository.getSyncStatus();
        if (!status.supported) {
          // Browser preview: exactly this shape, nothing else.
          expect(status).toEqual({ supported: false });
          return;
        }
        expect(status).toEqual({
          supported: true,
          identity: null,
          changeCounter: 0,
          lastPublishCounter: 0,
          pendingChanges: 0,
          captureEnabled: false,
          backfillComplete: false,
          backfillProgress: null,
          firstMergeBackupPath: null,
          peers: [],
        });
        // Before the identity exists there are no counters to read, and no snapshot to take.
        await expect(repository.readSyncPublishCounters()).resolves.toBeNull();
        await expect(repository.recordSyncFirstMergeBackup("/backups/first.db")).rejects.toThrow(
          /identity has not been created/,
        );
        await expect(repository.readSyncSnapshot("gtd")).rejects.toThrow(
          /identity has not been created/,
        );
      });

      it("creates an identity only where sync is supported, and rejects in browser preview", async () => {
        const repository = await factory();
        const supported = (await repository.getSyncStatus()).supported;
        if (!supported) {
          await expect(
            repository.ensureSyncIdentity({ deviceId: DEVICE, deviceName: "Laptop" }),
          ).rejects.toThrow(/unavailable in browser preview/);
          await expect(repository.getSyncStatus()).resolves.toEqual({ supported: false });
          return;
        }
        await expect(
          repository.ensureSyncIdentity({ deviceId: DEVICE, deviceName: "Laptop" }),
        ).resolves.toEqual({
          deviceId: DEVICE,
          deviceName: "Laptop",
          created: true,
          repaired: false,
        });
        await expect(repository.getSyncStatus()).resolves.toMatchObject({
          supported: true,
          identity: { deviceId: DEVICE, deviceName: "Laptop" },
        });
      });

      it("leaves user data untouched when asking for sync status", async () => {
        const repository = await factory();
        const entry = createEmptyDailyEntry("2026-03-31");
        entry.morningIntention = "Rien ne change";
        await repository.saveDailyEntry(entry);
        await repository.getSyncStatus();
        await expect(repository.getDailyEntry("2026-03-31")).resolves.toMatchObject({
          morningIntention: "Rien ne change",
        });
      });
    });
  });

  describe("task duration estimate", () => {
    it("keeps a whole number of minutes, drops anything else and can be cleared", async () => {
      const repository = await factory();
      const task = await repository.createTask({ title: "Trier", bucket: "next_action" });
      const stored = async () =>
        (await repository.listTasks({ includeCompleted: true })).find(({ id }) => id === task.id);

      await repository.saveTask({ ...task, estimateMinutes: 45 });
      expect((await stored())?.estimateMinutes).toBe(45);

      await repository.saveTask({ ...task, estimateMinutes: 5000 });
      expect((await stored())?.estimateMinutes).toBeUndefined();

      await repository.saveTask({ ...task, estimateMinutes: 30 });
      await repository.saveTask({ ...task, estimateMinutes: null });
      expect((await stored())?.estimateMinutes).toBeUndefined();
    });
  });

  describe("field-level saves", () => {
    it("writes only the given fields of a day, starting it empty when it has no row", async () => {
      const repository = await factory();
      await repository.patchDailyEntry("2026-10-03", { morningIntention: "Focus" });
      await repository.patchDailyEntry("2026-10-03", { metrics: { pushups: 20 } });
      await repository.patchDailyEntry("2026-10-03", {
        metrics: { qualiteSommeil: 80 },
        nightReflection: "Calm",
      });
      await repository.patchDailyEntry("2026-10-03", { metrics: { pushups: null } });

      const stored = await repository.getDailyEntry("2026-10-03");
      expect(stored).toMatchObject({ morningIntention: "Focus", nightReflection: "Calm" });
      expect(stored?.metrics).toMatchObject({ qualiteSommeil: 80, pushups: null });
    });

    it("keeps both of two concurrent patches of one review", async () => {
      const repository = await factory();
      await Promise.all([
        repository.patchWeeklyReview("2026-09-27", { notes: { bilan: "Mine" } }),
        repository.patchWeeklyReview("2026-09-27", { ritualChecklist: { bilan: true } }),
        repository.patchMonthlyReview("2026-10", { notes: { bilan: "Mine" } }),
        repository.patchMonthlyReview("2026-10", { status: "closed" }),
      ]);

      await expect(repository.getWeeklyReview("2026-09-27")).resolves.toMatchObject({
        notes: expect.objectContaining({ bilan: "Mine" }),
        ritualChecklist: expect.objectContaining({ bilan: true }),
      });
      await expect(repository.getMonthlyReview("2026-10")).resolves.toMatchObject({
        status: "closed",
        notes: expect.objectContaining({ bilan: "Mine" }),
      });
    });

    it("counts subscription tokens apart, so they are never priced", async () => {
      const repository = await factory();
      const save = (model: string, tokens: number) =>
        repository.saveAiMessage({
          id: `usage-${model}`,
          surface: "coach_pulse",
          scopeKey: `usage-${model}`,
          stance: "open",
          kind: "open",
          inputHash: model,
          promptVersion: "coach_pulse.v1",
          model,
          status: "ok",
          bodyJson: null,
          bodyText: null,
          deltaClass: null,
          notified: false,
          tokensPrompt: tokens,
          tokensCompletion: tokens,
          latencyMs: null,
          createdAt: new Date(2026, 7, 15, 12).toISOString(),
        });
      await save("vendor/model", 10);
      await save("claude:claude-opus-5-6", 200);
      await save("chatgpt:default", 3_000);
      // The prefix is exact: this is a plain model name that happens to look alike.
      await save("Claude:custom", 5);
      // Written by the app itself: nobody was called.
      await save("local", 0);
      await save("derived", 0);

      await expect(repository.computeAiUsageForMonth("2026-08")).resolves.toMatchObject({
        callCount: 4,
        tokensTotal: 6_430,
        tokensInSubscription: 6_400,
        byProvider: [
          { provider: "openrouter", callCount: 2, tokensPrompt: 15, tokensCompletion: 15 },
          { provider: "claude", callCount: 1, tokensPrompt: 200, tokensCompletion: 200 },
          { provider: "chatgpt", callCount: 1, tokensPrompt: 3_000, tokensCompletion: 3_000 },
        ],
      });
    });
  });
};
