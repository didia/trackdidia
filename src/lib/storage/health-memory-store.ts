import {
  defaultHealthConnection,
  HEALTH_SOURCES,
  type HealthConnection,
  type HealthDailyRecord,
  type HealthSource,
  normalizeHealthConnection,
  normalizeHealthDailyRecord,
  shouldReplaceHealthRecord,
} from "../../domain/health";

const recordKey = (source: HealthSource, date: string): string => `${source}\u0000${date}`;

const cloneRecord = (record: HealthDailyRecord): HealthDailyRecord => structuredClone(record);

/** In-memory mirror of `HealthSqliteStore`, used by `MemoryRepository`. Same semantics. */
export class HealthMemoryStore {
  private records = new Map<string, HealthDailyRecord>();
  private connections = new Map<HealthSource, HealthConnection>();

  listRecords(range: { from: string; to: string; source?: HealthSource }): HealthDailyRecord[] {
    return [...this.records.values()]
      .filter(
        (record) =>
          record.date >= range.from &&
          record.date <= range.to &&
          (range.source === undefined || record.source === range.source),
      )
      .sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source))
      .map(cloneRecord);
  }

  upsertRecords(records: readonly HealthDailyRecord[]): void {
    const normalized = records.map(normalizeHealthDailyRecord);
    for (const record of normalized) {
      const key = recordKey(record.source, record.date);
      if (shouldReplaceHealthRecord(this.records.get(key) ?? null, record)) {
        this.records.set(key, record);
      }
    }
  }

  deleteRecords(source: HealthSource): void {
    for (const [key, record] of this.records) {
      if (record.source === source) {
        this.records.delete(key);
      }
    }
  }

  getConnection(source: HealthSource): HealthConnection {
    return { ...(this.connections.get(source) ?? defaultHealthConnection(source)) };
  }

  saveConnection(connection: HealthConnection): HealthConnection {
    const next = normalizeHealthConnection(connection);
    this.connections.set(next.source, next);
    return { ...next };
  }

  listConnections(): HealthConnection[] {
    return HEALTH_SOURCES.map((source) => this.getConnection(source));
  }
}
