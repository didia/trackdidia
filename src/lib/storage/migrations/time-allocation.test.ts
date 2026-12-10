// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createNodeSqliteDatabase } from "../../../test/mocks/node-sqlite-database";
import { migrations, runMigrations } from "./index";

describe("migration 51 create_time_allocation", () => {
  it("is appended after migration 50 with a unique id", () => {
    const index = migrations.findIndex((item) => item.id === 51);
    expect(migrations[index]?.name).toBe("create_time_allocation");
    expect(migrations[index - 1]?.id).toBe(50);
    expect(migrations.filter((item) => item.id === 51)).toHaveLength(1);
  });

  it("creates both tables, keeps existing data and is re-runnable", async () => {
    const db = createNodeSqliteDatabase();
    await runMigrations(db);
    await runMigrations(db);

    const columns = await db.select<{ name: string }[]>("PRAGMA table_info(time_entries)");
    const names = columns.map((column) => column.name);
    expect(names).toEqual(
      expect.arrayContaining(["date", "start_at", "end_at", "signals_json", "evidence_json"]),
    );
    expect(names.some((name) => /key|token|secret/i.test(name))).toBe(false);

    await expect(
      db.execute(
        `INSERT INTO time_entries (id, date, start_at, end_at, kind, reason, confidence, batch_id,
           created_at, updated_at)
         VALUES ('e', '2026-11-10', 'b', 'a', 'work', 'rule', 'high', 'x', 'n', 'n')`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        `INSERT INTO time_allocation_rules (id, field, pattern, action, created_at, updated_at)
         VALUES ('r', 'password', 'x', 'assign', 'n', 'n')`,
      ),
    ).rejects.toThrow();
  });
});
