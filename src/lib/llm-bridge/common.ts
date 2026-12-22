/** Shared by the bridge tool modules. */
import type { AssistantScope, AssistantSection } from "../../domain/assistant/rights";
import type { AutonomyDecision } from "../../domain/assistant/policy";
import type { AssistantActionType } from "../../domain/assistant/types";

/** JSON-RPC error carrying the code the Rust transport forwards to the MCP client. */
export class BridgeRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "BridgeRpcError";
  }
}

export const UNAUTHORIZED = -32001;
export const INVALID_PARAMS = -32602;
export const METHOD_NOT_FOUND = -32601;

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** A read tool needs its section ticked, a writing tool its scope. Never sent to clients. */
  requires:
    | { section: AssistantSection }
    /** Listed when one of these is ticked; each part of the answer then checks its own. */
    | { anySection: readonly AssistantSection[] }
    /** `section`: also what it must read. `chatting`: never for a scheduled client. */
    | { scope: AssistantScope; section?: AssistantSection; chatting?: boolean };
}

/** What the calling client may do, read again for every request. */
export interface BridgeAccess {
  scopes: readonly AssistantScope[];
  sections: readonly AssistantSection[];
  decide(action: AssistantActionType): AutonomyDecision;
  /** Which client is calling: for its own history. */
  clientId?: string;
  /** A scheduled client names its run on every write, so its limits hold. */
  requiresRun?: boolean;
}

export type Args = Record<string, unknown>;

export const optionalString = (args: Args, key: string, maxLength: number): string | undefined => {
  const value = args[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`${key} must be a string`);
  }
  if (value.length > maxLength) {
    throw new Error(`${key} is longer than ${maxLength} characters`);
  }
  return value;
};

/** An integer argument inside `[min, max]`; out of bounds is an error the model can correct. */
export const boundedInteger = (
  args: Args,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  const value = args[key];
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer from ${min} to ${max}`);
  }
  return value;
};

export const textResult = (data: unknown, isError = false) => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  ...(isError ? { isError: true } : {}),
});
