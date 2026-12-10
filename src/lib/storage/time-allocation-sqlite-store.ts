import {
  assertNoOverlap,
  normalizeRuleInput,
  normalizeTimeEntryDraft,
} from "../../domain/time-allocation/entries";
import type {
  AllocationConfidence,
  AllocationReason,
  TimeAllocationRule,
  TimeAllocationRuleAction,
  TimeAllocationRuleField,
  TimeAllocationRuleInput,
  TimeEntry,
  TimeEntryDraft,
  TimeEntryEvidence,
  TimeEntryKind,
} from "../../domain/time-allocation/types";
import { createEntityId, nowIso } from "../gtd/shared";
import type { Database } from "./sqlite-db";

interface EntryRow {
  id: string;
  date: string;
  start_at: string;
  end_at: string;
  project_id: string | null;
  task_id: string | null;
  kind: TimeEntryKind;
  reason: AllocationReason;
  reason_detail: string;
  confidence: AllocationConfidence;
  signals_json: string;
  evidence_json: string | null;
  batch_id: string;
  created_at: string;
  updated_at: string;
}

const parseJson = <T>(value: string | null, fallback: T): T => {
  if (value === null) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

const mapEntryRow = (row: EntryRow): TimeEntry => ({
  id: row.id,
  date: row.date,
  startAt: row.start_at,
  endAt: row.end_at,
  projectId: row.project_id,
  taskId: row.task_id,
  kind: row.kind,
  reason: row.reason,
  reasonDetail: row.reason_detail,
  confidence: row.confidence,
  signals: parseJson<Record<string, number>>(row.signals_json, {}),
  evidence: parseJson<TimeEntryEvidence | null>(row.evidence_json, null),
  batchId: row.batch_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

interface RuleRow {
  id: string;
  field: TimeAllocationRuleField;
  pattern: string;
  action: TimeAllocationRuleAction;
  project_id: string | null;
  task_id: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
}

const mapRuleRow = (row: RuleRow): TimeAllocationRule => ({
  id: row.id,
  field: row.field,
  pattern: row.pattern,
  action: row.action,
  projectId: row.project_id,
  taskId: row.task_id,
  enabled: Boolean(row.enabled),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * SQLite-backed store for confirmed time entries and allocation rules (migration 51). Its methods
 * never enter the writer queue themselves: the repository wraps mutators in
 * `writeExclusive`/`writeTransaction`, which also makes the overlap check of `confirmEntries` atomic.
 */
export class TimeAllocationSqliteStore {
  constructor(private readonly getDb: () => Promise<Database>) {}

  async listEntries(range: { from: string; to: string }): Promise<TimeEntry[]> {
    const db = await this.getDb();
    const rows = await db.select<EntryRow[]>(
      "SELECT * FROM time_entries WHERE date >= $1 AND date <= $2 ORDER BY start_at, id",
      [range.from, range.to],
    );
    return rows.map(mapEntryRow);
  }

  async confirmEntries(drafts: readonly TimeEntryDraft[]): Promise<TimeEntry[]> {
    const normalized = drafts
      .map(normalizeTimeEntryDraft)
      .sort((a, b) => a.startAt.localeCompare(b.startAt));
    if (normalized.length === 0) return [];
    const db = await this.getDb();
    const maxEnd = normalized.reduce((max, draft) => (draft.endAt > max ? draft.endAt : max), "");
    const existing = await db.select<{ start_at: string; end_at: string }[]>(
      "SELECT start_at, end_at FROM time_entries WHERE start_at < $1 AND end_at > $2",
      [maxEnd, normalized[0].startAt],
    );
    assertNoOverlap(
      normalized,
      existing.map((row) => ({ startAt: row.start_at, endAt: row.end_at })),
    );
    const batchId = createEntityId("time-batch");
    const createdAt = nowIso();
    const saved: TimeEntry[] = [];
    for (const draft of normalized) {
      const entry: TimeEntry = {
        ...draft,
        id: createEntityId("time-entry"),
        batchId,
        createdAt,
        updatedAt: createdAt,
      };
      await db.execute(
        `INSERT INTO time_entries (
          id, date, start_at, end_at, project_id, task_id, kind, reason, reason_detail,
          confidence, signals_json, evidence_json, batch_id, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          entry.id,
          entry.date,
          entry.startAt,
          entry.endAt,
          entry.projectId,
          entry.taskId,
          entry.kind,
          entry.reason,
          entry.reasonDetail,
          entry.confidence,
          JSON.stringify(entry.signals),
          entry.evidence === null ? null : JSON.stringify(entry.evidence),
          entry.batchId,
          entry.createdAt,
          entry.updatedAt,
        ],
      );
      saved.push(entry);
    }
    return saved;
  }

  async deleteEntry(id: string): Promise<void> {
    const db = await this.getDb();
    await db.execute("DELETE FROM time_entries WHERE id = $1", [id]);
  }

  async deleteBatch(batchId: string): Promise<number> {
    const db = await this.getDb();
    const result = await db.execute("DELETE FROM time_entries WHERE batch_id = $1", [batchId]);
    return result.rowsAffected;
  }

  async purgeEvidence(beforeDate: string): Promise<number> {
    const db = await this.getDb();
    const result = await db.execute(
      `UPDATE time_entries SET evidence_json = NULL, updated_at = $1
       WHERE date < $2 AND evidence_json IS NOT NULL`,
      [nowIso(), beforeDate],
    );
    return result.rowsAffected;
  }

  async listRules(): Promise<TimeAllocationRule[]> {
    const db = await this.getDb();
    const rows = await db.select<RuleRow[]>(
      "SELECT * FROM time_allocation_rules ORDER BY created_at, id",
    );
    return rows.map(mapRuleRow);
  }

  async saveRule(input: TimeAllocationRuleInput): Promise<TimeAllocationRule> {
    const normalized = normalizeRuleInput(input);
    const rules = await this.listRules();
    // One rule per matcher: correcting the same thing again replaces the previous answer.
    const existing = rules.find((rule) =>
      input.id
        ? rule.id === input.id
        : rule.field === normalized.field &&
          rule.pattern.toLowerCase() === normalized.pattern.toLowerCase(),
    );
    const now = nowIso();
    const rule: TimeAllocationRule = {
      ...normalized,
      id: existing?.id ?? input.id ?? createEntityId("time-rule"),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const db = await this.getDb();
    await db.execute(
      `INSERT INTO time_allocation_rules (
        id, field, pattern, action, project_id, task_id, enabled, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(id) DO UPDATE SET
        field = excluded.field,
        pattern = excluded.pattern,
        action = excluded.action,
        project_id = excluded.project_id,
        task_id = excluded.task_id,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at`,
      [
        rule.id,
        rule.field,
        rule.pattern,
        rule.action,
        rule.projectId,
        rule.taskId,
        rule.enabled ? 1 : 0,
        rule.createdAt,
        rule.updatedAt,
      ],
    );
    return rule;
  }

  async deleteRule(id: string): Promise<void> {
    const db = await this.getDb();
    await db.execute("DELETE FROM time_allocation_rules WHERE id = $1", [id]);
  }
}
