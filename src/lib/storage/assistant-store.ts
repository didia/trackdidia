import type {
  AssistantAction,
  AssistantActionFilters,
  AssistantClient,
  AssistantRun,
  AssistantRunFilters,
} from "../../domain/assistant/types";

/**
 * The journal tables. Device-local: nothing here ever leaves the laptop. Callers own the
 * transaction. Lists are newest first, the later insert first among equal instants.
 */
export interface AssistantStore {
  getClient(id: string): Promise<AssistantClient | null>;
  listClients(): Promise<AssistantClient[]>;
  saveClient(client: AssistantClient): Promise<void>;
  getRun(id: string): Promise<AssistantRun | null>;
  listRuns(filters?: AssistantRunFilters): Promise<AssistantRun[]>;
  saveRun(run: AssistantRun): Promise<void>;
  getAction(id: string): Promise<AssistantAction | null>;
  findActionByKey(clientId: string, idempotencyKey: string): Promise<AssistantAction | null>;
  listActions(filters?: AssistantActionFilters): Promise<AssistantAction[]>;
  saveAction(action: AssistantAction): Promise<void>;
  /** Ends undo for actions decided before `before`. */
  clearChangesBefore(before: string): Promise<void>;
  /** Deletes old actions and the runs left without any; resolves the number of actions. */
  deleteBefore(before: string): Promise<number>;
}
