import {
  assertNoOverlap,
  normalizeRuleInput,
  normalizeTimeEntryDraft,
} from "../../domain/time-allocation/entries";
import type {
  TimeAllocationRule,
  TimeAllocationRuleInput,
  TimeEntry,
  TimeEntryDraft,
} from "../../domain/time-allocation/types";
import { createEntityId, nowIso } from "../gtd/shared";

const clone = <T>(value: T): T => structuredClone(value);

const byStart = (a: TimeEntry, b: TimeEntry): number =>
  a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id);

/** In-memory mirror of `TimeAllocationSqliteStore`, used by `MemoryRepository`. Same semantics. */
export class TimeAllocationMemoryStore {
  private entries = new Map<string, TimeEntry>();
  private rules = new Map<string, TimeAllocationRule>();

  listEntries(range: { from: string; to: string }): TimeEntry[] {
    return [...this.entries.values()]
      .filter((entry) => entry.date >= range.from && entry.date <= range.to)
      .sort(byStart)
      .map(clone);
  }

  confirmEntries(drafts: readonly TimeEntryDraft[]): TimeEntry[] {
    const normalized = drafts.map(normalizeTimeEntryDraft);
    assertNoOverlap(normalized, [...this.entries.values()]);
    const batchId = createEntityId("time-batch");
    const createdAt = nowIso();
    const saved = normalized.map((draft) => ({
      ...draft,
      id: createEntityId("time-entry"),
      batchId,
      createdAt,
      updatedAt: createdAt,
    }));
    for (const entry of saved) this.entries.set(entry.id, entry);
    return saved.sort(byStart).map(clone);
  }

  deleteEntry(id: string): void {
    this.entries.delete(id);
  }

  deleteBatch(batchId: string): number {
    let deleted = 0;
    for (const [id, entry] of this.entries) {
      if (entry.batchId !== batchId) continue;
      this.entries.delete(id);
      deleted += 1;
    }
    return deleted;
  }

  purgeEvidence(beforeDate: string): number {
    let purged = 0;
    for (const entry of this.entries.values()) {
      if (entry.date >= beforeDate || entry.evidence === null) continue;
      entry.evidence = null;
      entry.updatedAt = nowIso();
      purged += 1;
    }
    return purged;
  }

  listRules(): TimeAllocationRule[] {
    return [...this.rules.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(clone);
  }

  saveRule(input: TimeAllocationRuleInput): TimeAllocationRule {
    const normalized = normalizeRuleInput(input);
    const existing = input.id
      ? this.rules.get(input.id)
      : // One rule per matcher: correcting the same thing again replaces the previous answer.
        [...this.rules.values()].find(
          (rule) =>
            rule.field === normalized.field &&
            rule.pattern.toLowerCase() === normalized.pattern.toLowerCase(),
        );
    const now = nowIso();
    const rule: TimeAllocationRule = {
      ...normalized,
      id: existing?.id ?? input.id ?? createEntityId("time-rule"),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.rules.set(rule.id, rule);
    return clone(rule);
  }

  deleteRule(id: string): void {
    this.rules.delete(id);
  }
}
