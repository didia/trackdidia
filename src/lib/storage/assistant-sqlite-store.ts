import type {
  AssistantAction,
  AssistantActionFilters,
  AssistantClient,
  AssistantRun,
  AssistantRunFilters,
} from "../../domain/assistant/types";
import type { AssistantStore } from "./assistant-store";
import { safeParseJson } from "./sqlite/safe-parse-json";
import type { Database } from "./sqlite-db";

interface ClientRow {
  id: string;
  name: string;
  preset: AssistantClient["preset"];
  token_hash: string;
  scopes_json: string;
  read_sections_json: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

interface RunRow {
  id: string;
  client_id: string;
  kind: AssistantRun["kind"];
  scope_key: string;
  status: AssistantRun["status"];
  summary: string;
  started_at: string;
  ended_at: string | null;
}

interface ActionRow {
  id: string;
  run_id: string;
  client_id: string;
  idempotency_key: string;
  action_type: AssistantAction["actionType"];
  target_table: AssistantAction["entityType"];
  entity_id: string;
  status: AssistantAction["status"];
  reason: string;
  payload_json: string;
  changes_json: string | null;
  event_ids_json: string;
  decision_reason: AssistantAction["decisionReason"];
  edited: number;
  created_at: string;
  decided_at: string | null;
  undone_at: string | null;
  expires_at: string | null;
}

const CLIENT_COLUMNS =
  "id, name, preset, token_hash, scopes_json, read_sections_json, created_at, last_used_at, revoked_at";
const RUN_COLUMNS = "id, client_id, kind, scope_key, status, summary, started_at, ended_at";
const ACTION_COLUMNS =
  "id, run_id, client_id, idempotency_key, action_type, target_table, entity_id, status, reason, payload_json, changes_json, event_ids_json, decision_reason, created_at, decided_at, undone_at, expires_at, edited";

const placeholders = (columns: string): string =>
  columns
    .split(",")
    .map((_, index) => `$${index + 1}`)
    .join(", ");

const upsert = (table: string, columns: string): string => {
  const updates = columns
    .split(",")
    .map((column) => column.trim())
    .filter((column) => column !== "id")
    .map((column) => `${column} = excluded.${column}`)
    .join(", ");
  return `INSERT INTO ${table} (${columns}) VALUES (${placeholders(columns)})
    ON CONFLICT(id) DO UPDATE SET ${updates}`;
};

const toClient = (row: ClientRow): AssistantClient => ({
  id: row.id,
  name: row.name,
  preset: row.preset,
  tokenHash: row.token_hash,
  scopes: safeParseJson<AssistantClient["scopes"]>(row.scopes_json, []),
  readSections: safeParseJson<AssistantClient["readSections"]>(row.read_sections_json, []),
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at,
});

const toRun = (row: RunRow): AssistantRun => ({
  id: row.id,
  clientId: row.client_id,
  kind: row.kind,
  scopeKey: row.scope_key,
  status: row.status,
  summary: row.summary,
  startedAt: row.started_at,
  endedAt: row.ended_at,
});

const toAction = (row: ActionRow): AssistantAction => ({
  id: row.id,
  runId: row.run_id,
  clientId: row.client_id,
  idempotencyKey: row.idempotency_key,
  actionType: row.action_type,
  entityType: row.target_table,
  entityId: row.entity_id,
  status: row.status,
  reason: row.reason,
  request: JSON.parse(row.payload_json),
  changes: row.changes_json === null ? null : safeParseJson(row.changes_json, null),
  eventIds: safeParseJson<string[]>(row.event_ids_json, []),
  decisionReason: row.decision_reason,
  edited: row.edited === 1,
  createdAt: row.created_at,
  decidedAt: row.decided_at,
  undoneAt: row.undone_at,
  expiresAt: row.expires_at,
});

/** `WHERE` clause over the given columns, skipping absent filters. */
const conditions = (filters: Array<[string, readonly string[] | undefined]>) => {
  const params: string[] = [];
  const clauses = filters.flatMap(([column, values]) => {
    if (!values?.length) return [];
    const marks = values.map((value) => `$${params.push(value)}`).join(", ");
    return [`${column} IN (${marks})`];
  });
  return { params, where: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "" };
};

const limitClause = (limit: number | undefined): string =>
  limit === undefined ? "" : ` LIMIT ${Math.max(0, Math.trunc(limit))}`;

export class AssistantSqliteStore implements AssistantStore {
  constructor(private readonly getDb: () => Promise<Database>) {}

  async getClient(id: string): Promise<AssistantClient | null> {
    const db = await this.getDb();
    const rows = await db.select<ClientRow[]>(
      `SELECT ${CLIENT_COLUMNS} FROM assistant_clients WHERE id = $1`,
      [id],
    );
    return rows[0] ? toClient(rows[0]) : null;
  }

  async listClients(): Promise<AssistantClient[]> {
    const db = await this.getDb();
    const rows = await db.select<ClientRow[]>(
      `SELECT ${CLIENT_COLUMNS} FROM assistant_clients ORDER BY created_at DESC, rowid DESC`,
    );
    return rows.map(toClient);
  }

  async saveClient(client: AssistantClient): Promise<void> {
    const db = await this.getDb();
    await db.execute(upsert("assistant_clients", CLIENT_COLUMNS), [
      client.id,
      client.name,
      client.preset,
      client.tokenHash,
      JSON.stringify(client.scopes),
      JSON.stringify(client.readSections),
      client.createdAt,
      client.lastUsedAt,
      client.revokedAt,
    ]);
  }

  async getRun(id: string): Promise<AssistantRun | null> {
    const db = await this.getDb();
    const rows = await db.select<RunRow[]>(
      `SELECT ${RUN_COLUMNS} FROM assistant_runs WHERE id = $1`,
      [id],
    );
    return rows[0] ? toRun(rows[0]) : null;
  }

  async listRuns(filters: AssistantRunFilters = {}): Promise<AssistantRun[]> {
    const db = await this.getDb();
    const { where, params } = conditions([
      ["client_id", filters.clientId ? [filters.clientId] : undefined],
      ["status", filters.status ? [filters.status] : undefined],
    ]);
    const rows = await db.select<RunRow[]>(
      `SELECT ${RUN_COLUMNS} FROM assistant_runs${where}
       ORDER BY started_at DESC, rowid DESC${limitClause(filters.limit)}`,
      params,
    );
    return rows.map(toRun);
  }

  async saveRun(run: AssistantRun): Promise<void> {
    const db = await this.getDb();
    await db.execute(upsert("assistant_runs", RUN_COLUMNS), [
      run.id,
      run.clientId,
      run.kind,
      run.scopeKey,
      run.status,
      run.summary,
      run.startedAt,
      run.endedAt,
    ]);
  }

  async getAction(id: string): Promise<AssistantAction | null> {
    const db = await this.getDb();
    const rows = await db.select<ActionRow[]>(
      `SELECT ${ACTION_COLUMNS} FROM assistant_actions WHERE id = $1`,
      [id],
    );
    return rows[0] ? toAction(rows[0]) : null;
  }

  async findActionByKey(clientId: string, idempotencyKey: string): Promise<AssistantAction | null> {
    const db = await this.getDb();
    const rows = await db.select<ActionRow[]>(
      `SELECT ${ACTION_COLUMNS} FROM assistant_actions
       WHERE client_id = $1 AND idempotency_key = $2`,
      [clientId, idempotencyKey],
    );
    return rows[0] ? toAction(rows[0]) : null;
  }

  async listActions(filters: AssistantActionFilters = {}): Promise<AssistantAction[]> {
    const db = await this.getDb();
    const { where, params } = conditions([
      ["run_id", filters.runId ? [filters.runId] : undefined],
      ["client_id", filters.clientId ? [filters.clientId] : undefined],
      ["status", filters.status],
    ]);
    const since = filters.createdAfter
      ? `${where ? " AND" : " WHERE"} created_at >= $${params.push(filters.createdAfter)}`
      : "";
    const rows = await db.select<ActionRow[]>(
      `SELECT ${ACTION_COLUMNS} FROM assistant_actions${where}${since}
       ORDER BY created_at DESC, rowid DESC${limitClause(filters.limit)}`,
      params,
    );
    return rows.map(toAction);
  }

  async saveAction(action: AssistantAction): Promise<void> {
    const db = await this.getDb();
    await db.execute(upsert("assistant_actions", ACTION_COLUMNS), [
      action.id,
      action.runId,
      action.clientId,
      action.idempotencyKey,
      action.actionType,
      action.entityType,
      action.entityId,
      action.status,
      action.reason,
      JSON.stringify(action.request),
      action.changes === null ? null : JSON.stringify(action.changes),
      JSON.stringify(action.eventIds),
      action.decisionReason,
      action.createdAt,
      action.decidedAt,
      action.undoneAt,
      action.expiresAt,
      action.edited ? 1 : 0,
    ]);
  }

  async clearChangesBefore(before: string): Promise<void> {
    const db = await this.getDb();
    await db.execute(
      `UPDATE assistant_actions SET changes_json = NULL
       WHERE changes_json IS NOT NULL AND COALESCE(decided_at, created_at) < $1`,
      [before],
    );
  }

  async deleteBefore(before: string): Promise<number> {
    const db = await this.getDb();
    const result = await db.execute("DELETE FROM assistant_actions WHERE created_at < $1", [
      before,
    ]);
    await db.execute(
      `DELETE FROM assistant_runs WHERE started_at < $1
       AND id NOT IN (SELECT run_id FROM assistant_actions)`,
      [before],
    );
    return result.rowsAffected;
  }
}
