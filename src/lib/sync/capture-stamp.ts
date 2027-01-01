import { defaultAppSettings, normalizeAppSettings } from "../../domain/settings";
import type { Database } from "../storage/sqlite-db";
import {
  assertRegistryMatchesSchema,
  isCapturedTable,
  type LiveTableSchema,
  readLiveSchema,
  SETTINGS_TABLE,
} from "./capture-install";
import { buildEntityCodec, contentHash, type RawRow } from "./capture-decode";
import {
  deleteBehavior,
  fetchSplitsOf,
  parentOfSplitSnapshot,
  splitSnapshotJson,
  stampTransaction,
} from "./capture-finance";
import { captureRecurringInstance } from "./capture-recurrence";
import { createHlcBatch, type HlcBatch } from "./clock-store";
import { entityIdOf, parseEntityId, type PrimaryKeyValue } from "./entity-id";
import {
  buildFieldClockUpdates,
  canonicalJson,
  type FieldClocks,
  type FieldClockSpec,
  getOwn,
  jsonDeepEqual,
  type JsonRecord,
  rowHlc,
  setOwn,
  splitFieldClockKey,
} from "./field-clocks";
import { encodeHlc, toSeedHlc } from "./hlc";
import { FINANCE_SPLITS, FINANCE_TRANSACTIONS } from "./merge-finance";
import { parseTombstoneRow, type TombstoneRow, tombstoneRowJson } from "./tombstone-row";
import { bumpChangeCounterSql } from "./domain-counters";
import {
  getTableRegistration,
  publishDomainOfEntityType,
  SETTING_ENTITY_TYPE,
  settingKeys,
  settingRule,
  type SyncDomain,
} from "./registry";

/**
 * Change capture, part 3: turning `sync_dirty` marks into clocks, inside the writer's transaction.
 *
 * The capture triggers (see `capture-install.ts`) only say WHAT changed. Everything here decides
 * WHETHER it really changed and stamps the clocks, so an `UPDATE` that sets identical values, or a
 * generator that finds nothing to do, writes nothing and moves no counter.
 *
 * For every mark the live database is the truth, not the mark's `op`: a row that exists is an
 * upsert, a row that is gone is a delete. That makes the result independent of the order of the
 * statements inside the transaction (delete then re-insert, REPLACE, cascades).
 *
 * Per entity, by merge class:
 * - field-clock: decode the row (`capture-decode.ts`), compare it with the stored snapshot, stamp
 *   one fresh clock on exactly the fields / map keys / set elements that changed
 *   (`buildFieldClockUpdates`), store the new clocks and snapshot.
 * - everything else captured (row-clock, monotonic-status, child-set, pomodoro): compare a content
 *   hash with the stored one and, only when different, set `row_hlc` to a fresh clock.
 * - `gtd_tasks` rows that are recurring instances also feed the recurrence sidecars
 *   (`capture-recurrence.ts`), derived from the same snapshot diff.
 * - delete: tombstone an entity that has a live meta row (`deleted_at` = `row_hlc` = a fresh clock;
 *   the field clocks are kept) and drop its snapshot. An entity that never had a meta row was never
 *   published, so nothing is written for it. A field-clock entity's tombstone also keeps the deleted
 *   row's values (`deleted_row_json`, from the `old_row` the delete trigger recorded): an edit made in
 *   the same transaction before the delete, which no stamp has seen, is stamped first (a clock before
 *   the delete's), so the values always agree with the clocks.
 * - a row that exists again after a tombstone starts over as a creation and clears `deleted_at`.
 * - `app_settings`: per synced key (device keys and secrets are skipped, never stored), an entity of
 *   type `setting`. The baseline of a key with no snapshot is its default value, so a database that
 *   never changed a key never stamps it, and joining with defaults can never beat a peer's value.
 *
 * The finance categorization unit (`capture-finance.ts`): a `finance_transactions` row also stamps
 * the unit clocks of `{category_id, category_source, has_splits}` + its split children in its
 * `field_clocks_json`, derived from the same snapshot diff in the same transaction. A child mark
 * re-evaluates its parent; children and statement snapshots leave no tombstone (`deleteBehavior`).
 */

const CHUNK = 100;

// A clock only used to ask "would anything change?" without consuming a real one.
const PROBE_HLC = encodeHlc(0, 0, "probe");

interface DirtyMark {
  rid: number;
  entity_type: string;
  entity_id: string;
  op: string;
  /** The deleted row as JSON (field-clock tables' delete marks only). */
  old_row?: string | null;
}

export interface MetaRow {
  entity_id: string;
  field_clocks_json: string;
  row_hlc: string;
  deleted_at: string | null;
  /** The tombstone's values as JSON; `null` / absent: unknown. */
  deleted_row_json?: string | null;
}

/** A stored meta row as the merge reads it. */
export const localMetaOf = (
  meta: MetaRow,
): {
  fieldClocks: FieldClocks;
  rowHlc: string;
  deletedAt: string | null;
  deletedRow: TombstoneRow | null;
} => ({
  fieldClocks: parseClocks(meta.field_clocks_json),
  rowHlc: meta.row_hlc,
  deletedAt: meta.deleted_at,
  deletedRow: meta.deleted_at === null ? null : parseTombstoneRow(meta.deleted_row_json),
});

export interface SnapshotRow {
  entity_id: string;
  snapshot_json: string | null;
  content_hash: string | null;
}

export interface MetaWrite {
  entityId: string;
  fieldClocksJson: string;
  rowHlc: string;
  deletedAt: string | null;
  /** A tombstone's values (`tombstoneRowJson`); leave out for a live entity or unknown values. */
  deletedRowJson?: string | null;
}

export interface SnapshotWrite {
  entityId: string;
  snapshotJson: string | null;
  contentHash: string | null;
}

export interface Outcome {
  metaWrites: MetaWrite[];
  snapshotWrites: SnapshotWrite[];
  snapshotDeletes: string[];
  /** Entities whose meta row is dropped outright (a delete that leaves no tombstone). */
  metaDeletes: string[];
}

export const emptyOutcome = (): Outcome => ({
  metaWrites: [],
  snapshotWrites: [],
  snapshotDeletes: [],
  metaDeletes: [],
});

export const chunked = <T>(items: readonly T[], size = CHUNK): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

export const placeholders = (count: number, start = 1): string =>
  Array.from({ length: count }, (_, index) => `$${start + index}`).join(", ");

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const parseClocks = (json: string | null | undefined): FieldClocks => {
  try {
    const parsed: unknown = JSON.parse(json ?? "{}");
    if (!isPlainRecord(parsed)) return {};
    const clocks: FieldClocks = {};
    for (const key of Object.keys(parsed)) {
      const value = parsed[key];
      if (typeof value === "string") {
        setOwn(clocks, key, value);
      }
    }
    return clocks;
  } catch {
    return {};
  }
};

const parseSnapshot = (json: string | null | undefined): JsonRecord | null => {
  if (typeof json !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * True when a map column's decoded JSON can be merged per key: absent, a plain object, or an array
 * of objects with unique string ids. Mirrors what `buildFieldClockUpdates` accepts, so it never
 * throws `FieldClockShapeError`.
 */
const isMergeableMap = (value: unknown): boolean => {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) {
    const ids = new Set<string>();
    for (const item of value) {
      if (!isPlainRecord(item) || typeof item.id !== "string" || ids.has(item.id)) return false;
      ids.add(item.id);
    }
    return true;
  }
  return isPlainRecord(value);
};

const withoutKeys = (clocks: FieldClocks, drop: (key: string) => boolean): FieldClocks => {
  const result: FieldClocks = {};
  for (const key of Object.keys(clocks)) {
    const value = clocks[key];
    if (!drop(key) && value !== undefined) setOwn(result, key, value);
  }
  return result;
};

/**
 * Ages the clocks of a row a plan just seeded, so any edit a person makes, here or on another
 * laptop, is later than it. `deletedAt` is the delete the row comes back from, if any. The row's
 * ship cursor is left as it is.
 */
export const seedClocks = async (
  db: Database,
  table: string,
  entityId: string,
  deletedAt: string | null,
): Promise<void> => {
  const rows = await db.select<{ field_clocks_json: string }[]>(
    "SELECT field_clocks_json FROM sync_entity_meta WHERE entity_type = $1 AND entity_id = $2",
    [table, entityId],
  );
  if (!rows[0]) return;
  const clocks = parseClocks(rows[0].field_clocks_json);
  for (const key of Object.keys(clocks)) {
    setOwn(clocks, key, toSeedHlc(clocks[key] as string, deletedAt));
  }
  await db.execute(
    "UPDATE sync_entity_meta SET field_clocks_json = $1 WHERE entity_type = $2 AND entity_id = $3",
    [canonicalJson(clocks), table, entityId],
  );
};

/**
 * `buildFieldClockUpdates` that survives user data it cannot merge per key, because a throw here
 * would roll back the user's own save, and keeps the clock map consistent with the stored shape of
 * every map column. A field is either atomic (one bare clock `field`) or per key (`field.<key>`
 * clocks), never both:
 *
 * - next value unmergeable: the field is demoted to one atomic scalar for this stamp. When that
 *   scalar is stamped, the field's per-key clocks are dropped.
 * - next value mergeable but the stored previous value was not (the snapshot holds a broken
 *   shape): the previous map is treated as empty so every current key is an add. If that yields no
 *   per-key stamp (the new value is empty) the field is stamped atomically instead, so the repair
 *   is still a change. Whenever per-key clocks of a field are stamped, its bare clock is dropped.
 * - `stale` (clocks of a previous life of a re-created row): every per-key or per-element clock of
 *   a map / OR-set field that the new row no longer holds is stamped at `hlc`, which is a removal
 *   dated after the delete, instead of keeping the older clock of the key's last edit.
 *
 * Returns `clocks` itself (same reference) when nothing needs stamping.
 */
const computeClocks = (
  previous: JsonRecord | null,
  next: JsonRecord,
  hlc: string,
  spec: FieldClockSpec,
  clocks: FieldClocks,
  stale: FieldClocks = {},
): FieldClocks => {
  const scalars = [...(spec.scalars ?? [])];
  const maps: string[] = [];
  const demoted: string[] = [];
  const repaired: string[] = [];
  let effectivePrevious = previous;
  for (const field of spec.maps ?? []) {
    if (!isMergeableMap(next[field])) {
      demoted.push(field);
      scalars.push(field);
      continue;
    }
    maps.push(field);
    if (previous !== null && !isMergeableMap(previous[field])) {
      repaired.push(field);
      effectivePrevious = { ...effectivePrevious, [field]: null };
    }
  }

  let result = buildFieldClockUpdates(effectivePrevious, next, hlc, {
    scalars,
    maps,
    sets: spec.sets,
    clocks,
  });

  const staleKeys: string[] = [];
  const perKeyFields = new Set([...maps, ...(spec.sets ?? [])]);
  for (const key of Object.keys(stale)) {
    const { field, key: nested } = splitFieldClockKey(key);
    if (nested !== null && perKeyFields.has(field) && getOwn(result, key) === undefined) {
      staleKeys.push(key);
    }
  }
  if (staleKeys.length > 0) {
    result = { ...result };
    for (const key of staleKeys) setOwn(result, key, hlc);
  }

  const isStamped = (key: string): boolean =>
    getOwn(result, key) === hlc && getOwn(clocks, key) !== hlc;
  const perKeyStamped = (field: string): boolean =>
    Object.keys(result).some((key) => key.startsWith(`${field}.`) && isStamped(key));

  // A repaired field whose new value yields no per-key stamp (the broken value became an empty
  // map) still changed: stamp it atomically so the change is captured instead of lost.
  for (const field of repaired) {
    if (!perKeyStamped(field)) {
      result = { ...result };
      setOwn(result, field, hlc);
    }
  }

  if (result === clocks) return clocks;
  const prefixes = demoted.filter(isStamped).map((field) => `${field}.`);
  // Atomic or per key, never both: once per-key clocks of a field are stamped, its bare clock goes.
  const bare = maps.filter((field) => getOwn(result, field) !== undefined && perKeyStamped(field));
  if (prefixes.length === 0 && bare.length === 0) return result;
  return withoutKeys(
    result,
    (key) => prefixes.some((prefix) => key.startsWith(prefix)) || bare.includes(key),
  );
};

// ---------------------------------------------------------------------------------------------
// Batched reads and writes
// ---------------------------------------------------------------------------------------------

export const fetchRows = async (
  db: Database,
  table: string,
  primaryKey: readonly string[],
  keys: readonly (readonly PrimaryKeyValue[])[],
): Promise<RawRow[]> => {
  if (keys.length === 0) return [];
  if (primaryKey.length === 1) {
    return db.select<RawRow[]>(
      `SELECT * FROM "${table}" WHERE "${primaryKey[0]}" IN (${placeholders(keys.length)})`,
      keys.map((key) => key[0]),
    );
  }
  const width = primaryKey.length;
  const tuples = keys.map((_, row) => `(${placeholders(width, row * width + 1)})`).join(", ");
  return db.select<RawRow[]>(
    `SELECT * FROM "${table}" WHERE (${primaryKey.map((column) => `"${column}"`).join(", ")}) IN (VALUES ${tuples})`,
    keys.flat(),
  );
};

export const fetchMeta = async (
  db: Database,
  entityType: string,
  ids: readonly string[],
): Promise<Map<string, MetaRow>> => {
  const found = new Map<string, MetaRow>();
  if (ids.length === 0) return found;
  const rows = await db.select<MetaRow[]>(
    `SELECT entity_id, field_clocks_json, row_hlc, deleted_at, deleted_row_json FROM sync_entity_meta
     WHERE entity_type = $1 AND entity_id IN (${placeholders(ids.length, 2)})`,
    [entityType, ...ids],
  );
  for (const row of rows) found.set(row.entity_id, row);
  return found;
};

export const fetchSnapshots = async (
  db: Database,
  entityType: string,
  ids: readonly string[],
): Promise<Map<string, SnapshotRow>> => {
  const found = new Map<string, SnapshotRow>();
  if (ids.length === 0) return found;
  const rows = await db.select<SnapshotRow[]>(
    `SELECT entity_id, snapshot_json, content_hash FROM sync_entity_snapshot
     WHERE entity_type = $1 AND entity_id IN (${placeholders(ids.length, 2)})`,
    [entityType, ...ids],
  );
  for (const row of rows) found.set(row.entity_id, row);
  return found;
};

export const writeOutcome = async (
  db: Database,
  entityType: string,
  outcome: Outcome,
): Promise<void> => {
  for (const batch of chunked(outcome.metaWrites)) {
    const values = batch.map((_, row) => `(${placeholders(6, row * 6 + 1)})`).join(", ");
    await db.execute(
      `INSERT OR REPLACE INTO sync_entity_meta
         (entity_type, entity_id, field_clocks_json, row_hlc, deleted_at, deleted_row_json)
       VALUES ${values}`,
      batch.flatMap((write) => [
        entityType,
        write.entityId,
        write.fieldClocksJson,
        write.rowHlc,
        write.deletedAt,
        write.deletedRowJson ?? null,
      ]),
    );
  }
  for (const batch of chunked(outcome.snapshotWrites)) {
    const values = batch.map((_, row) => `(${placeholders(4, row * 4 + 1)})`).join(", ");
    await db.execute(
      `INSERT OR REPLACE INTO sync_entity_snapshot
         (entity_type, entity_id, snapshot_json, content_hash) VALUES ${values}`,
      batch.flatMap((write) => [entityType, write.entityId, write.snapshotJson, write.contentHash]),
    );
  }
  for (const batch of chunked(outcome.snapshotDeletes)) {
    await db.execute(
      `DELETE FROM sync_entity_snapshot WHERE entity_type = $1 AND entity_id IN (${placeholders(batch.length, 2)})`,
      [entityType, ...batch],
    );
  }
  for (const batch of chunked(outcome.metaDeletes)) {
    await db.execute(
      `DELETE FROM sync_entity_meta WHERE entity_type = $1 AND entity_id IN (${placeholders(batch.length, 2)})`,
      [entityType, ...batch],
    );
  }
};

// ---------------------------------------------------------------------------------------------
// Per-table stamping
// ---------------------------------------------------------------------------------------------

const stampTableMarks = async (
  db: Database,
  table: string,
  marks: readonly DirtyMark[],
  live: LiveTableSchema,
  issuer: HlcBatch,
  /** Collects the transactions whose splits changed (only for the splits table). */
  parents?: Set<string>,
  /** The transactions whose splits changed in this pass (only for the transactions table). */
  changedChildren?: ReadonlySet<string>,
): Promise<number> => {
  const { primaryKey } = getTableRegistration(table);
  const codec = buildEntityCodec(table, live.columns);

  // Re-encode every mark through entityIdOf so meta keys are always canonical.
  const wanted = new Map<string, PrimaryKeyValue[]>();
  /** The deleted rows the delete triggers recorded, by canonical entity id. */
  const oldRows = new Map<string, TombstoneRow>();
  for (const mark of marks) {
    const key = parseEntityId(table, mark.entity_id);
    if (key === null) continue;
    try {
      const id = entityIdOf(table, key);
      wanted.set(id, key);
      const oldRow = parseTombstoneRow(mark.old_row);
      if (oldRow !== null && mark.op === "delete") oldRows.set(id, oldRow);
    } catch {
      /* a malformed mark carries nothing to stamp */
    }
  }

  let stamped = 0;
  for (const batch of chunked([...wanted.entries()])) {
    const ids = batch.map(([id]) => id);
    const rows = new Map<string, RawRow>();
    for (const row of await fetchRows(
      db,
      table,
      primaryKey,
      batch.map(([, key]) => key),
    )) {
      try {
        rows.set(
          entityIdOf(
            table,
            primaryKey.map((column) => row[column]),
          ),
          row,
        );
      } catch {
        /* a row with a NULL key cannot be addressed */
      }
    }
    const metas = await fetchMeta(db, table, ids);
    const snapshots = await fetchSnapshots(db, table, ids);
    const outcome = emptyOutcome();
    // The splits of the transactions of this batch (their unit signature covers them).
    const splitsOf = table === FINANCE_TRANSACTIONS ? await fetchSplitsOf(db, ids) : null;

    for (const id of ids) {
      const row = rows.get(id);
      const meta = metas.get(id);
      const snapshot = snapshots.get(id);

      if (row === undefined) {
        if (snapshot) outcome.snapshotDeletes.push(id);
        if (table === FINANCE_SPLITS && parents) {
          const parent = parentOfSplitSnapshot(snapshot);
          if (parent !== null) parents.add(parent);
        }
        const behavior = deleteBehavior(table);
        if (behavior === "drop") {
          if (meta) outcome.metaDeletes.push(id);
        } else if (meta && meta.deleted_at === null) {
          let fieldClocksJson = behavior === "tombstone-clear" ? "{}" : meta.field_clocks_json;
          let deletedRow: TombstoneRow | null = null;
          const oldRow = oldRows.get(id);
          if (codec.kind === "field" && behavior === "tombstone" && oldRow !== undefined) {
            // The tombstone's values are the row as the delete saw it. An edit made earlier in the
            // same transaction was never stamped (stamping happens once, at the end), so it is
            // stamped now, one clock before the delete's: values and clocks then describe the same
            // state, and the edit is part of what a later resurrection recovers.
            const previous = parseSnapshot(snapshot?.snapshot_json);
            const known = parseClocks(meta.field_clocks_json);
            const record = codec.decode(oldRow);
            if (previous !== null && !jsonDeepEqual(previous, record)) {
              const editHlc = await issuer.next();
              fieldClocksJson = canonicalJson(
                computeClocks(previous, record, editHlc, codec.spec, known),
              );
            }
            deletedRow = oldRow;
          }
          const hlc = await issuer.next();
          outcome.metaWrites.push({
            entityId: id,
            fieldClocksJson,
            rowHlc: hlc,
            deletedAt: hlc,
            deletedRowJson: tombstoneRowJson(deletedRow),
          });
        }
        continue;
      }

      const liveMeta = meta && meta.deleted_at === null ? meta : undefined;
      const record = codec.decode(row);

      if (codec.kind === "field") {
        const previous = liveMeta ? parseSnapshot(snapshot?.snapshot_json) : null;
        const known = meta ? parseClocks(meta.field_clocks_json) : {};
        // A creation (new row, or a row that exists again after its tombstone) starts from clean
        // clocks: carrying the old map over would leave an omitted key dated at its last edit,
        // which an older peer add could beat. The old clocks only feed removal stamps.
        const existing = previous === null ? {} : known;
        const stale = previous === null ? known : {};
        if (previous !== null) {
          if (jsonDeepEqual(previous, record)) continue;
          // Would a clock move at all? (A set that was only reordered would not.)
          if (computeClocks(previous, record, PROBE_HLC, codec.spec, existing) === existing) {
            continue;
          }
        }
        const hlc = await issuer.next();
        const clocks = computeClocks(previous, record, hlc, codec.spec, existing, stale);
        if (table === "gtd_tasks") {
          // A recurring instance is a sequence of occurrences: record what this stamp changed in
          // the gtd sidecars, in the same transaction (see capture-recurrence.ts).
          await captureRecurringInstance(db, previous, record, hlc);
        }
        outcome.metaWrites.push({
          entityId: id,
          fieldClocksJson: canonicalJson(clocks),
          rowHlc: rowHlc(clocks) ?? hlc,
          deletedAt: null,
        });
        outcome.snapshotWrites.push({
          entityId: id,
          snapshotJson: canonicalJson(record),
          contentHash: null,
        });
        continue;
      }

      const hash = contentHash(record);
      if (splitsOf !== null) {
        const stamp = await stampTransaction({
          row,
          children: splitsOf.get(id) ?? [],
          childChanged: changedChildren?.has(id) === true,
          rowHash: hash,
          meta: liveMeta,
          snapshot,
          issue: () => issuer.next(),
          parseClocks,
        });
        if (stamp !== null) {
          outcome.metaWrites.push({ entityId: id, ...stamp.meta });
          outcome.snapshotWrites.push({ entityId: id, ...stamp.snapshot });
        }
        continue;
      }
      if (liveMeta && snapshot?.content_hash === hash) continue;
      if (table === FINANCE_SPLITS) parents?.add(String(row.transaction_id));
      const hlc = await issuer.next();
      outcome.metaWrites.push({
        entityId: id,
        fieldClocksJson: meta?.field_clocks_json ?? "{}",
        rowHlc: hlc,
        deletedAt: null,
      });
      outcome.snapshotWrites.push({
        entityId: id,
        snapshotJson:
          table === FINANCE_SPLITS ? splitSnapshotJson(String(row.transaction_id)) : null,
        contentHash: hash,
      });
    }

    await writeOutcome(db, table, outcome);
    stamped += outcome.metaWrites.length;
  }
  return stamped;
};

/** Settings keys that may leave the machine: registered, not device-scope, not a secret. */
export const capturedSettingKeys = (): string[] =>
  settingKeys().filter((key) => {
    const rule = settingRule(key);
    return rule.scope !== "device" && rule.secret !== true;
  });

const stampSettings = async (
  db: Database,
  issuer: HlcBatch,
  touched: Set<SyncDomain>,
): Promise<number> => {
  const rows = await db.select<{ value: string }[]>("SELECT value FROM app_settings WHERE id = 1");
  if (!rows[0]) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rows[0].value);
  } catch {
    return 0;
  }
  if (!isPlainRecord(parsed)) return 0;
  const defaults = defaultAppSettings();
  const settings = normalizeAppSettings(parsed, defaults) as unknown as Record<string, unknown>;
  const defaultValues = defaults as unknown as Record<string, unknown>;
  const keys = capturedSettingKeys();
  const snapshots = new Map<string, SnapshotRow>();
  for (const batch of chunked(keys)) {
    for (const [id, row] of await fetchSnapshots(db, SETTING_ENTITY_TYPE, batch)) {
      snapshots.set(id, row);
    }
  }

  const outcome = emptyOutcome();
  for (const key of keys) {
    const next = settings[key] ?? null;
    const snapshot = snapshots.get(key);
    let previous: unknown = defaultValues[key] ?? null;
    if (snapshot?.snapshot_json != null) {
      try {
        previous = JSON.parse(snapshot.snapshot_json);
      } catch {
        /* a corrupt snapshot falls back to the default baseline */
      }
    }
    if (jsonDeepEqual(previous, next)) continue;
    const hlc = await issuer.next();
    outcome.metaWrites.push({ entityId: key, fieldClocksJson: "{}", rowHlc: hlc, deletedAt: null });
    outcome.snapshotWrites.push({
      entityId: key,
      snapshotJson: canonicalJson(next),
      contentHash: null,
    });
    touched.add(publishDomainOfEntityType(SETTING_ENTITY_TYPE, key));
  }
  await writeOutcome(db, SETTING_ENTITY_TYPE, outcome);
  return outcome.metaWrites.length;
};

// ---------------------------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------------------------

const MARK_CHUNK = 500;

/** The bundle domain of a captured table (never `device` or a sidecar: those have no capture triggers). */
const domainOfCapturedTable = (table: string): SyncDomain => publishDomainOfEntityType(table);

/**
 * Drains `sync_dirty`: stamps clocks for every real change and bumps
 * `sync_identity.change_counter` by the number of stamped entities, and the per-domain counters of
 * the domains they belong to (`domain-counters.ts`). Returns that number.
 *
 * Must run inside the transaction that wrote the marks (the repository's `beforeCommit` hook), so a
 * rollback undoes marks, meta, snapshots, clocks and counter together. Errors propagate: a failed
 * stamp must roll the user's write back rather than leave an unstamped change behind.
 *
 * Costs one `SELECT ... LIMIT 1` when there is nothing to do, and touches nothing else.
 */
export const stampDirtyEntities = async (db: Database, nowMs: number): Promise<number> => {
  const pending = await db.select<{ present: number }[]>(
    "SELECT 1 AS present FROM sync_dirty LIMIT 1",
  );
  if (pending.length === 0) return 0;

  // Marks only exist while an identity row does, but the identity could have been removed since
  // (a restored database). Without it no clock can be issued; the next enable re-scans everything.
  const identity = await db.select<{ id: number }[]>("SELECT id FROM sync_identity WHERE id = 1");
  if (identity.length === 0) {
    await db.execute("DELETE FROM sync_dirty");
    return 0;
  }

  const issuer = createHlcBatch(db, nowMs);
  const schemaCache = new Map<string, LiveTableSchema>();
  let stamped = 0;
  /** The bundle domains whose entities were stamped: their change counters move with the global one. */
  const touched = new Set<SyncDomain>();
  const stampCounted = async (table: string, pending: Promise<number>): Promise<number> => {
    const count = await pending;
    if (count > 0) touched.add(domainOfCapturedTable(table));
    return count;
  };

  for (;;) {
    const marks = await db.select<DirtyMark[]>(
      "SELECT rowid AS rid, entity_type, entity_id, op, old_row FROM sync_dirty ORDER BY rowid LIMIT $1",
      [MARK_CHUNK],
    );
    if (marks.length === 0) break;

    const byType = new Map<string, DirtyMark[]>();
    for (const mark of marks) {
      const bucket = byType.get(mark.entity_type);
      if (bucket) bucket.push(mark);
      else byType.set(mark.entity_type, [mark]);
    }
    // The splits go first: a changed (or removed) child re-evaluates the unit of its transaction,
    // which is then stamped in this same pass with the children it now has.
    const parents = new Set<string>();
    const hasSplitMarks = byType.has(FINANCE_SPLITS);
    const tables = [...byType.keys(), ...(hasSplitMarks ? [FINANCE_TRANSACTIONS] : [])].filter(
      (type) => isCapturedTable(type),
    );
    const missing = [...new Set(tables)].filter((table) => !schemaCache.has(table));
    if (missing.length > 0) {
      for (const [table, live] of await readLiveSchema(db, missing)) {
        schemaCache.set(table, live);
      }
    }
    if (hasSplitMarks && isCapturedTable(FINANCE_SPLITS)) {
      stamped += await stampCounted(
        FINANCE_SPLITS,
        stampTableMarks(
          db,
          FINANCE_SPLITS,
          byType.get(FINANCE_SPLITS) as DirtyMark[],
          assertRegistryMatchesSchema(FINANCE_SPLITS, schemaCache.get(FINANCE_SPLITS)),
          issuer,
          parents,
        ),
      );
      byType.delete(FINANCE_SPLITS);
    }
    if (parents.size > 0) {
      const bucket = byType.get(FINANCE_TRANSACTIONS) ?? [];
      const present = new Set(bucket.map((mark) => mark.entity_id));
      for (const id of parents) {
        if (!present.has(id))
          bucket.push({ rid: -1, entity_type: FINANCE_TRANSACTIONS, entity_id: id, op: "upsert" });
      }
      byType.set(FINANCE_TRANSACTIONS, bucket);
    }
    for (const [type, typeMarks] of byType) {
      if (type === SETTINGS_TABLE) {
        stamped += await stampSettings(db, issuer, touched);
      } else if (isCapturedTable(type)) {
        stamped += await stampCounted(
          type,
          stampTableMarks(
            db,
            type,
            typeMarks,
            assertRegistryMatchesSchema(type, schemaCache.get(type)),
            issuer,
            undefined,
            type === FINANCE_TRANSACTIONS ? parents : undefined,
          ),
        );
      }
      // Any other entity type is not captured here; the mark is dropped below.
    }

    const rids = marks.map((mark) => mark.rid);
    await db.execute(`DELETE FROM sync_dirty WHERE rowid IN (${placeholders(rids.length)})`, rids);
  }

  if (stamped > 0) {
    await issuer.flush();
    await db.execute(bumpChangeCounterSql(touched, "$1"), [stamped]);
  }
  return stamped;
};
