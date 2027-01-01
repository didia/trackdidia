// @vitest-environment node
import { describe, expect, it } from "vitest";
// SAFETY: in-memory SQLite only (`createNodeSqliteDatabase` defaults to `:memory:`).
import { createNodeSqliteDatabase } from "../../../test/mocks/node-sqlite-database";
import { migrations, runMigrations } from "./index";

describe("migration 56 add_commitments", () => {
  it("only adds: nothing is dropped, rewritten or removed", () => {
    const migration = migrations.find(({ id }) => id === 56);
    expect(migration?.name).toBe("add_commitments");
    expect(migration?.sql).not.toMatch(/\b(DROP|DELETE|INSERT|REPLACE|UPDATE)\b/i);
  });

  it("keeps the days already written, and can run again after a crash before the ledger", async () => {
    const db = await createNodeSqliteDatabase();
    await runMigrations(db);
    const columns = await db.select<{ name: string; notnull: number; dflt_value: string | null }[]>(
      "PRAGMA table_info(daily_entries)",
    );
    // Every other required column gets a value; the new one is left out, as in an older row.
    const required = columns.filter(
      ({ name, notnull, dflt_value }) =>
        name !== "principle_details_json" && (name === "date" || (notnull && dflt_value === null)),
    );
    await db.execute(
      `INSERT INTO daily_entries (${required.map(({ name }) => name).join(", ")})
       VALUES (${required.map(({ name }) => (name === "date" ? "'2026-10-26'" : "'{}'")).join(", ")})`,
    );
    const before = await db.select("SELECT * FROM daily_entries");
    await db.execute("DELETE FROM schema_migrations WHERE id = 56");
    await runMigrations(db);
    expect(await db.select("SELECT * FROM daily_entries")).toEqual(before);
    expect(await db.select("SELECT id FROM schema_migrations WHERE id = 56")).toHaveLength(1);
    expect(await db.select("SELECT * FROM weekly_commitments")).toEqual([]);
  });
});
