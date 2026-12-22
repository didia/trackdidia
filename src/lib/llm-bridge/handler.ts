import { overridesWithGrants } from "../../domain/assistant/earned";
import { decideAutonomy } from "../../domain/assistant/policy";
import { effectiveScopes, effectiveSections } from "../../domain/assistant/rights";
import type { AssistantActionType } from "../../domain/assistant/types";
import { nowIso } from "../gtd/shared";
import type { AppRepository } from "../storage/repository";
import { getBridgePrompt, listBridgePrompts } from "./prompts";
import {
  type BridgeAccess,
  BridgeRpcError,
  type BridgeTool,
  callBridgeTool,
  INVALID_PARAMS,
  LLM_BRIDGE_TOOLS,
  METHOD_NOT_FOUND,
  toolsFor,
  UNAUTHORIZED,
} from "./tools";

export interface BridgeRequest {
  method: string;
  params: unknown;
  /** Which client's token the listener matched. */
  clientId: string;
}

/** How often "last used" is written: enough to see a client is alive, without a write per call. */
const TOUCH_INTERVAL_MS = 60_000;

const loadAccess = async (repository: AppRepository, clientId: string): Promise<BridgeAccess> => {
  const client = (await repository.listAssistantClients()).find(
    (candidate) => candidate.id === clientId,
  );
  if (!client || client.revokedAt) {
    throw new BridgeRpcError(UNAUTHORIZED, "Unknown or revoked client");
  }
  if (!client.lastUsedAt || Date.now() - Date.parse(client.lastUsedAt) > TOUCH_INTERVAL_MS) {
    await repository.updateAssistantClient(client.id, { lastUsedAt: nowIso() });
  }
  const settings = await repository.getSettings();
  const scopes = effectiveScopes(client, settings.syncProfile);
  const overrides =
    client.preset === "loop" && Object.keys(settings.assistantAutonomyGrants).length > 0
      ? overridesWithGrants({
          overrides: settings.assistantAutonomy,
          grants: settings.assistantAutonomyGrants,
          actions: await repository.listAssistantActions({ status: ["undone"] }),
          routineIds: new Set(
            (await repository.listAssistantClients())
              .filter((candidate) => candidate.preset === "loop")
              .map((candidate) => candidate.id),
          ),
          now: nowIso(),
        })
      : settings.assistantAutonomy;
  return {
    clientId: client.id,
    // Only a client that can open a run can be asked for one: on a work profile it cannot.
    requiresRun: client.preset === "loop" && scopes.includes("tasks"),
    scopes,
    // Nothing of finance exists for a client while the feature is off.
    sections: effectiveSections(client, settings.syncProfile).filter(
      (section) => settings.financeEnabled || !section.startsWith("finance_"),
    ),
    decide: (action: AssistantActionType) =>
      decideAutonomy({
        actions: [action],
        preset: client.preset,
        profile: settings.syncProfile,
        paused: settings.assistantPaused,
        overrides,
        run: { applied: 0, proposed: 0, openQuestions: 0 },
      }),
  };
};

/** Whether this client may open a run at all, asked before doing work on its behalf. */
export const mayStartRun = async (
  repository: AppRepository,
  clientId: string,
): Promise<boolean> => {
  try {
    const access = await loadAccess(repository, clientId);
    return toolsFor(access, LLM_BRIDGE_TOOLS).some((tool) => tool.name === "start_run");
  } catch {
    return false;
  }
};

/**
 * Answers the MCP methods the Rust transport forwards (`tools/*` and `prompts/*`). Rust
 * handles `initialize`, `ping`, and notifications itself. The client's rights are read again for
 * every request. `onMutation` fires after a call that wrote data so already-mounted GTD views can
 * reload.
 */
export const handleBridgeRequest = async (
  repository: AppRepository,
  request: BridgeRequest,
  onMutation: () => void,
  tools: readonly BridgeTool[] = LLM_BRIDGE_TOOLS,
): Promise<unknown> => {
  switch (request.method) {
    case "tools/list": {
      const access = await loadAccess(repository, request.clientId);
      return {
        tools: toolsFor(access, tools).map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      };
    }
    case "tools/call": {
      const access = await loadAccess(repository, request.clientId);
      const params = request.params;
      if (typeof params !== "object" || params === null || Array.isArray(params)) {
        throw new BridgeRpcError(INVALID_PARAMS, "params must be an object");
      }
      const { name, arguments: toolArguments } = params as {
        name?: unknown;
        arguments?: unknown;
      };
      if (typeof name !== "string") {
        throw new BridgeRpcError(INVALID_PARAMS, "params.name must be a string");
      }
      // A tool this client may not use answers like one that does not exist.
      if (!toolsFor(access, tools).some((tool) => tool.name === name)) {
        throw new BridgeRpcError(INVALID_PARAMS, `Unknown tool: ${name}`);
      }
      const outcome = await callBridgeTool(repository, name, toolArguments, access);
      if (outcome.mutated) {
        onMutation();
      }
      return outcome.result;
    }
    case "prompts/list":
      return listBridgePrompts(await loadAccess(repository, request.clientId));
    case "prompts/get": {
      const access = await loadAccess(repository, request.clientId);
      const params = (request.params ?? {}) as { name?: unknown; arguments?: unknown };
      return getBridgePrompt(access, params.name, params.arguments);
    }
    default:
      throw new BridgeRpcError(METHOD_NOT_FOUND, `Method not found: ${request.method}`);
  }
};
