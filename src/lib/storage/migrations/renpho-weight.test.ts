// @vitest-environment node
import { describe, expect, it } from "vitest";
// SAFETY: in-memory SQLite only (`createNodeSqliteDatabase` defaults to `:memory:`).
import { createNodeSqliteDatabase } from "../../../test/mocks/node-sqlite-database";
import { migrations, runMigrations } from "./index";

/** A database of the version before, holding invented health rows. */
const databaseAt56 = async () => {
  const db = createNodeSqliteDatabase();
  const later = migrations.filter(({ id }) => id > 56);
  await db.execute(migrations[0].sql);
  for (const { id, name } of later) {
    await db.execute("INSERT INTO schema_migrations (id, name, applied_at) VALUES ($1, $2, $3)", [
      id,
      name,
      "2026-12-01T00:00:00.000Z",
    ]);
  }
  await runMigrations(db);
  await db.execute("DELETE FROM schema_migrations WHERE id > 56");
  return db;
};

describe("migration 57 add_renpho_weight", () => {
  it("keeps every stored row and adds an empty weight", async () => {
    const db = await databaseAt56();
    await db.execute(
      `INSERT INTO health_daily_records (
         source, date, sleep_minutes, sleep_start, sleep_end, sleep_deep_min, sleep_rem_min,
         sleep_light_min, sleep_awake_min, sleep_efficiency, sleep_score, readiness_score, hrv_ms,
         resting_heart_rate, steps, active_calories, total_calories, source_updated_at, fetched_at
       ) VALUES
         ('oura', '2026-12-01', 420, '2026-11-30T23:00:00Z', '2026-12-01T06:00:00Z', 60, 90, 250,
          20, 91, 82, 77, 45, 52, 8000, 410, 2300, '2026-12-01T07:00:00.000Z', '2026-12-01T12:00:00.000Z'),
         ('google_health', '2026-12-01', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, 8100, NULL, NULL, NULL, '2026-12-01T12:00:00.000Z')`,
    );
    await db.execute(
      `INSERT INTO health_connections (
         source, enabled, connected, account_label, connected_at, last_sync_at, last_sync_status,
         last_error, needs_reconnect, updated_at
       ) VALUES ('oura', 1, 1, 'compte test', '2026-11-01T00:00:00.000Z',
         '2026-12-01T12:00:00.000Z', 'error', 'panne', 1, '2026-12-01T12:00:00.000Z')`,
    );
    const select = async (table: string) =>
      db.select<Record<string, unknown>[]>(`SELECT * FROM ${table} ORDER BY source`);
    const records = await select("health_daily_records");
    const connections = await select("health_connections");

    await runMigrations(db);

    expect(await select("health_daily_records")).toEqual(
      records.map((row) => ({ ...row, weight_kg: null })),
    );
    expect(await select("health_connections")).toEqual(connections);
    expect(
      await db.select(
        "SELECT name FROM sqlite_master WHERE name = 'idx_health_daily_records_date'",
      ),
    ).toHaveLength(1);
    expect(
      await db.select("SELECT name FROM sqlite_master WHERE name LIKE 'health%_next'"),
    ).toEqual([]);
  });

  it("accepts RENPHO in both tables and still refuses an unknown source", async () => {
    const db = createNodeSqliteDatabase();
    await runMigrations(db);
    const insert = async (source: string) => {
      await db.execute(
        "INSERT INTO health_daily_records (source, date, weight_kg, fetched_at) VALUES ($1, '2026-12-01', 80, 'x')",
        [source],
      );
      await db.execute("INSERT INTO health_connections (source, updated_at) VALUES ($1, 'x')", [
        source,
      ]);
    };
    await insert("renpho");
    await expect(insert("fitbit")).rejects.toThrow(/CHECK/);
    await expect(insert("renpho")).rejects.toThrow(/UNIQUE/);
  });
});
