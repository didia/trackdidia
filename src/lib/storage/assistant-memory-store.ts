import type {
  AssistantAction,
  AssistantActionFilters,
  AssistantClient,
  AssistantRun,
  AssistantRunFilters,
} from "../../domain/assistant/types";
import type { AssistantStore } from "./assistant-store";

const copy = <T>(value: T): T => structuredClone(value);

const newestFirst = <T>(rows: T[], at: (row: T) => string): T[] =>
  [...rows].reverse().sort((left, right) => at(right).localeCompare(at(left)));

export class AssistantMemoryStore implements AssistantStore {
  private clients = new Map<string, AssistantClient>();
  private runs = new Map<string, AssistantRun>();
  private actions = new Map<string, AssistantAction>();

  /** Rows are replaced, never mutated, so copying the maps is a snapshot. */
  snapshot(): () => void {
    const clients = new Map(this.clients);
    const runs = new Map(this.runs);
    const actions = new Map(this.actions);
    return () => {
      this.clients = clients;
      this.runs = runs;
      this.actions = actions;
    };
  }

  async getClient(id: string): Promise<AssistantClient | null> {
    const client = this.clients.get(id);
    return client ? copy(client) : null;
  }

  async listClients(): Promise<AssistantClient[]> {
    return newestFirst([...this.clients.values()], (client) => client.createdAt).map(copy);
  }

  async saveClient(client: AssistantClient): Promise<void> {
    const clash = [...this.clients.values()].some(
      (other) => other.id !== client.id && other.tokenHash === client.tokenHash,
    );
    if (clash) throw new Error("This token is already registered");
    this.clients.set(client.id, copy(client));
  }

  async getRun(id: string): Promise<AssistantRun | null> {
    const run = this.runs.get(id);
    return run ? copy(run) : null;
  }

  async listRuns(filters: AssistantRunFilters = {}): Promise<AssistantRun[]> {
    const rows = [...this.runs.values()].filter(
      (run) =>
        (!filters.clientId || run.clientId === filters.clientId) &&
        (!filters.status || run.status === filters.status),
    );
    return newestFirst(rows, (run) => run.startedAt)
      .slice(0, filters.limit ?? rows.length)
      .map(copy);
  }

  async saveRun(run: AssistantRun): Promise<void> {
    this.runs.set(run.id, copy(run));
  }

  async getAction(id: string): Promise<AssistantAction | null> {
    const action = this.actions.get(id);
    return action ? copy(action) : null;
  }

  async findActionByKey(clientId: string, idempotencyKey: string): Promise<AssistantAction | null> {
    const action = [...this.actions.values()].find(
      (candidate) => candidate.clientId === clientId && candidate.idempotencyKey === idempotencyKey,
    );
    return action ? copy(action) : null;
  }

  async listActions(filters: AssistantActionFilters = {}): Promise<AssistantAction[]> {
    const rows = [...this.actions.values()].filter(
      (action) =>
        (!filters.runId || action.runId === filters.runId) &&
        (!filters.clientId || action.clientId === filters.clientId) &&
        (!filters.status || filters.status.includes(action.status)) &&
        (!filters.createdAfter || action.createdAt >= filters.createdAfter),
    );
    return newestFirst(rows, (action) => action.createdAt)
      .slice(0, filters.limit ?? rows.length)
      .map(copy);
  }

  async saveAction(action: AssistantAction): Promise<void> {
    this.actions.set(action.id, copy(action));
  }

  async clearChangesBefore(before: string): Promise<void> {
    for (const [id, action] of this.actions) {
      if (action.changes && (action.decidedAt ?? action.createdAt) < before) {
        this.actions.set(id, { ...action, changes: null });
      }
    }
  }

  async deleteBefore(before: string): Promise<number> {
    let deleted = 0;
    for (const [id, action] of this.actions) {
      if (action.createdAt < before) {
        this.actions.delete(id);
        deleted += 1;
      }
    }
    const used = new Set([...this.actions.values()].map((action) => action.runId));
    for (const [id, run] of this.runs) {
      if (run.startedAt < before && !used.has(id)) this.runs.delete(id);
    }
    return deleted;
  }
}
