import {
  defaultHealthConnection,
  HEALTH_SOURCES,
  type HealthConnection,
  type HealthDailyRecord,
  type HealthSource,
  type HealthSyncStatus,
  normalizeHealthConnection,
  normalizeHealthDailyRecords,
} from "../../domain/health";
import type { Database } from "./sqlite-db";

interface RecordRow {
  source: HealthSource;
  date: string;
  sleep_minutes: number | null;
  sleep_start: string | null;
  sleep_end: string | null;
  sleep_deep_min: number | null;
  sleep_rem_min: number | null;
  sleep_light_min: number | null;
  sleep_awake_min: number | null;
  sleep_efficiency: number | null;
  sleep_score: number | null;
  readiness_score: number | null;
  hrv_ms: number | null;
  resting_heart_rate: number | null;
  steps: number | null;
  active_calories: number | null;
  total_calories: number | null;
  weight_kg: number | null;
  source_updated_at: string | null;
  fetched_at: string;
}

export const mapHealthRecordRow = (row: RecordRow): HealthDailyRecord => ({
  source: row.source,
  date: row.date,
  sleepMinutes: row.sleep_minutes,
  sleepStart: row.sleep_start,
  sleepEnd: row.sleep_end,
  sleepStages:
    row.sleep_deep_min !== null &&
    row.sleep_rem_min !== null &&
    row.sleep_light_min !== null &&
    row.sleep_awake_min !== null
      ? {
          deepMin: row.sleep_deep_min,
          remMin: row.sleep_rem_min,
          lightMin: row.sleep_light_min,
          awakeMin: row.sleep_awake_min,
        }
      : null,
  sleepEfficiency: row.sleep_efficiency,
  sleepScore: row.sleep_score,
  readinessScore: row.readiness_score,
  hrvMs: row.hrv_ms,
  restingHeartRate: row.resting_heart_rate,
  steps: row.steps,
  activeCalories: row.active_calories,
  totalCalories: row.total_calories,
  weightKg: row.weight_kg,
  sourceUpdatedAt: row.source_updated_at,
  fetchedAt: row.fetched_at,
});

interface ConnectionRow {
  source: HealthSource;
  enabled: number;
  connected: number;
  account_label: string;
  connected_at: string | null;
  last_sync_at: string | null;
  last_sync_status: HealthSyncStatus;
  last_error: string | null;
  needs_reconnect: number;
  updated_at: string;
}

export const mapHealthConnectionRow = (row: ConnectionRow): HealthConnection =>
  normalizeHealthConnection({
    source: row.source,
    enabled: Boolean(row.enabled),
    connected: Boolean(row.connected),
    accountLabel: row.account_label,
    connectedAt: row.connected_at,
    lastSyncAt: row.last_sync_at,
    lastSyncStatus: row.last_sync_status,
    lastError: row.last_error,
    needsReconnect: Boolean(row.needs_reconnect),
    updatedAt: row.updated_at,
  });

/**
 * SQLite-backed store for health daily records and connection state (migrations 50 and 57). Constructed
 * with `() => this.getDb()`; its methods never enter the writer queue themselves, the repository's
 * public mutators wrap them in `writeExclusive`/`writeTransaction`.
 */
export class HealthSqliteStore {
  constructor(private readonly getDb: () => Promise<Database>) {}

  async listRecords(range: {
    from: string;
    to: string;
    source?: HealthSource;
  }): Promise<HealthDailyRecord[]> {
    const db = await this.getDb();
    const rows = range.source
      ? await db.select<RecordRow[]>(
          `SELECT * FROM health_daily_records
           WHERE date >= $1 AND date <= $2 AND source = $3
           ORDER BY date, source`,
          [range.from, range.to, range.source],
        )
      : await db.select<RecordRow[]>(
          `SELECT * FROM health_daily_records
           WHERE date >= $1 AND date <= $2
           ORDER BY date, source`,
          [range.from, range.to],
        );
    return rows.map(mapHealthRecordRow);
  }

  /** Idempotent: an existing row with a newer `fetched_at` is kept, otherwise it is replaced. */
  async upsertRecords(records: readonly HealthDailyRecord[]): Promise<void> {
    const normalized = normalizeHealthDailyRecords(records);
    const db = await this.getDb();
    for (const record of normalized) {
      await db.execute(
        `INSERT INTO health_daily_records (
          source, date, sleep_minutes, sleep_start, sleep_end,
          sleep_deep_min, sleep_rem_min, sleep_light_min, sleep_awake_min,
          sleep_efficiency, sleep_score, readiness_score, hrv_ms, resting_heart_rate,
          steps, active_calories, total_calories, weight_kg, source_updated_at, fetched_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
        ON CONFLICT(source, date) DO UPDATE SET
          sleep_minutes = excluded.sleep_minutes,
          sleep_start = excluded.sleep_start,
          sleep_end = excluded.sleep_end,
          sleep_deep_min = excluded.sleep_deep_min,
          sleep_rem_min = excluded.sleep_rem_min,
          sleep_light_min = excluded.sleep_light_min,
          sleep_awake_min = excluded.sleep_awake_min,
          sleep_efficiency = excluded.sleep_efficiency,
          sleep_score = excluded.sleep_score,
          readiness_score = excluded.readiness_score,
          hrv_ms = excluded.hrv_ms,
          resting_heart_rate = excluded.resting_heart_rate,
          steps = excluded.steps,
          active_calories = excluded.active_calories,
          total_calories = excluded.total_calories,
          weight_kg = excluded.weight_kg,
          source_updated_at = excluded.source_updated_at,
          fetched_at = excluded.fetched_at
        WHERE excluded.fetched_at >= health_daily_records.fetched_at`,
        [
          record.source,
          record.date,
          record.sleepMinutes,
          record.sleepStart,
          record.sleepEnd,
          record.sleepStages?.deepMin ?? null,
          record.sleepStages?.remMin ?? null,
          record.sleepStages?.lightMin ?? null,
          record.sleepStages?.awakeMin ?? null,
          record.sleepEfficiency,
          record.sleepScore,
          record.readinessScore,
          record.hrvMs,
          record.restingHeartRate,
          record.steps,
          record.activeCalories,
          record.totalCalories,
          record.weightKg,
          record.sourceUpdatedAt,
          record.fetchedAt,
        ],
      );
    }
  }

  async deleteRecords(source: HealthSource): Promise<void> {
    const db = await this.getDb();
    await db.execute("DELETE FROM health_daily_records WHERE source = $1", [source]);
  }

  async getConnection(source: HealthSource): Promise<HealthConnection> {
    const db = await this.getDb();
    const rows = await db.select<ConnectionRow[]>(
      "SELECT * FROM health_connections WHERE source = $1",
      [source],
    );
    return rows[0] ? mapHealthConnectionRow(rows[0]) : defaultHealthConnection(source);
  }

  /** One entry per source, in `HEALTH_SOURCES` order; a never-saved source is the default. */
  async listConnections(): Promise<HealthConnection[]> {
    return Promise.all(HEALTH_SOURCES.map((source) => this.getConnection(source)));
  }

  async saveConnection(connection: HealthConnection): Promise<HealthConnection> {
    const next = normalizeHealthConnection(connection);
    const db = await this.getDb();
    await db.execute(
      `INSERT INTO health_connections (
        source, enabled, connected, account_label, connected_at, last_sync_at,
        last_sync_status, last_error, needs_reconnect, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(source) DO UPDATE SET
        enabled = excluded.enabled,
        connected = excluded.connected,
        account_label = excluded.account_label,
        connected_at = excluded.connected_at,
        last_sync_at = excluded.last_sync_at,
        last_sync_status = excluded.last_sync_status,
        last_error = excluded.last_error,
        needs_reconnect = excluded.needs_reconnect,
        updated_at = excluded.updated_at`,
      [
        next.source,
        next.enabled ? 1 : 0,
        next.connected ? 1 : 0,
        next.accountLabel,
        next.connectedAt,
        next.lastSyncAt,
        next.lastSyncStatus,
        next.lastError,
        next.needsReconnect ? 1 : 0,
        next.updatedAt,
      ],
    );
    return next;
  }
}
