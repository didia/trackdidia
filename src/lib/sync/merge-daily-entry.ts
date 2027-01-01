import type { RawRow } from "./capture-decode";
import { canonicalJson, fieldClockKey, getOwn, setOwn } from "./field-clocks";
import { compareHlc } from "./hlc";
import type { EntityMergeOutcome } from "./merge-entity";

/**
 * The one rule of `daily_entries` on top of the per-key field-clock merge: the answer to a principle
 * and its "not applicable" flag are a single decision, although they sit in two map columns. One
 * laptop marking it not applicable while another answers yes or no would otherwise keep both, so the
 * later of the two writes wins: either the answer is cleared or the flag (with its reason) is. Derived
 * from the merged values and clocks alone, and writes no clock, so every replica computes the same.
 */

const ANSWERS = "principles_json";
const DETAILS = "principle_details_json";

const parseMap = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

export const reconcilePrincipleDecisions = (
  localRow: RawRow | null,
  outcome: EntityMergeOutcome,
): EntityMergeOutcome => {
  if (outcome.meta.deletedAt !== null || (localRow === null && outcome.rowAction !== "insert")) {
    return outcome;
  }
  const row: RawRow = { ...localRow, ...outcome.columns };
  const answers = parseMap(row[ANSWERS]);
  const details = parseMap(row[DETAILS]);
  const clockOf = (column: string, key: string): string | null =>
    getOwn(outcome.meta.fieldClocks, fieldClockKey(column, key)) ??
    getOwn(outcome.meta.fieldClocks, column) ??
    null;

  const changed = new Set<string>();
  for (const key of Object.keys(details)) {
    const detail = getOwn(details, key) as { notApplicable?: unknown } | null;
    if (detail?.notApplicable !== true || typeof getOwn(answers, key) !== "boolean") continue;
    const answered = clockOf(ANSWERS, key);
    const flagged = clockOf(DETAILS, key);
    // An unstamped side loses to a stamped one; with neither stamped, or a tie, the flag stands.
    const answerIsLater =
      answered !== null && (flagged === null || compareHlc(answered, flagged) > 0);
    setOwn(answerIsLater ? details : answers, key, null);
    changed.add(answerIsLater ? DETAILS : ANSWERS);
  }
  if (changed.size === 0) return outcome;

  const columns = { ...outcome.columns };
  if (changed.has(ANSWERS)) columns[ANSWERS] = canonicalJson(answers);
  if (changed.has(DETAILS)) columns[DETAILS] = canonicalJson(details);
  return {
    ...outcome,
    columns,
    rowAction: outcome.rowAction === "insert" ? "insert" : "update",
  };
};
