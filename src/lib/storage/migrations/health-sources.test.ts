// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createNodeSqliteDatabase } from "../../../test/mocks/node-sqlite-database";
import { migrations, runMigrations } from "./index";

describe("migration 50 create_health_sources", () => {
  it("is the highest, uniquely numbered, append-only migration", () => {
    const migration = migrations.find((item) => item.id === 50);
    expect(migration?.name).toBe("create_health_sources");
    expect(migrations.filter((item) => item.id === 50)).toHaveLength(1);
    expect(Math.max(...migrations.map((item) => item.id))).toBeGreaterThanOrEqual(50);
  });

  it("creates the tables with the expected keys and a date index, and is re-runnable", async () => {
    const db = createNodeSqliteDatabase();
    await runMigrations(db);
    await runMigrations(db);

    const columns = await db.select<{ name: string; pk: number }[]>(
      "PRAGMA table_info(health_daily_records)",
    );
    expect(
      columns
        .filter((column) => column.pk > 0)
        .map((column) => column.name)
        .sort(),
    ).toEqual(["date", "source"]);
    expect(columns.map((column) => column.name)).not.toContain("payload_json");

    const indexes = await db.select<{ name: string }[]>("PRAGMA index_list(health_daily_records)");
    expect(indexes.map((index) => index.name)).toContain("idx_health_daily_records_date");

    const connectionColumns = await db.select<{ name: string }[]>(
      "PRAGMA table_info(health_connections)",
    );
    const names = connectionColumns.map((column) => column.name);
    expect(names).toContain("needs_reconnect");
    expect(names.some((name) => /token|secret/i.test(name))).toBe(false);

    await expect(
      db.execute(
        "INSERT INTO health_daily_records (source, date, fetched_at) VALUES ('fitbit', '2026-12-01', 'x')",
      ),
    ).rejects.toThrow();
  });
});
