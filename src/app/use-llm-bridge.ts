import { invoke } from "@tauri-apps/api/core";
import { notifyAssistantChange } from "./assistant-change";
import { requestCalendarSync } from "./use-calendar-sync";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { logDebug } from "../lib/debug";
import { isEveningRunStart, settleWithin } from "../lib/health-sync/before-evening";
import { handleBridgeRequest, mayStartRun } from "../lib/llm-bridge/handler";
import { BridgeRpcError } from "../lib/llm-bridge/tools";
import { createSerialQueue } from "../lib/serial-queue";
import type { AppRepository } from "../lib/storage/repository";
import { subscribeAssistantClientsChange } from "./assistant-clients-change";
import { notifyGtdExternalChange } from "./gtd-external-change";

export type LlmBridgeStatus =
  | { state: "off" }
  | { state: "starting" }
  | { state: "running"; port: number }
  | { state: "error"; message: string };

/** What a user change triggers, for a write that came through the bridge. */
const onBridgeWrite = (): void => {
  notifyGtdExternalChange();
  notifyAssistantChange();
  requestCalendarSync();
};

export const LLM_BRIDGE_REQUEST_EVENT = "llm-bridge-request";
const INTERNAL_ERROR = -32603;

interface BridgeRequestEvent {
  id: string;
  /** Which client's token the listener matched. */
  clientId: string;
  method: string;
  params: unknown;
}

/** Start/stop commands must reach Rust in order, or a late "stop" could kill a fresh server. */
const configureQueue = createSerialQueue();
/** The repository is a single connection: answer one MCP call at a time. */
const requestQueue = createSerialQueue();

const respond = (id: string, result: unknown, error: { code: number; message: string } | null) =>
  invoke("llm_bridge_respond", { id, result: result ?? null, error });

/**
 * Serves the local MCP endpoint's requests from the webview, where the repository lives.
 * Mounts only on desktop after a successful bootstrap (never in browser preview or the startup
 * fallback). The Rust listener starts only after the event listener is registered, so no request
 * can arrive before something can answer it. Request contents are never logged: only the method.
 */
export const useLlmBridge = (
  repository: AppRepository | null,
  options: {
    browserPreview: boolean;
    allowStart: boolean;
    enabled: boolean;
    port: number;
    /** Refreshes what an evening preparation reads; waited for at most 10 seconds. */
    beforeEveningRun?: () => Promise<unknown>;
  },
): { status: LlmBridgeStatus; retry: () => void } => {
  const { browserPreview, allowStart, enabled, port } = options;
  // Held in a ref: a new callback must not restart the listener.
  const beforeEveningRunRef = useRef(options.beforeEveningRun);
  beforeEveningRunRef.current = options.beforeEveningRun;
  const [status, setStatus] = useState<LlmBridgeStatus>({ state: "off" });
  // Bumping this reruns the effect with unchanged settings, e.g. after a port was freed.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  // A created, rotated or revoked client restarts the listener, which also cuts open connections.
  useEffect(() => subscribeAssistantClientsChange(retry), [retry]);

  useEffect(() => {
    if (!repository || browserPreview || !allowStart || !enabled) {
      setStatus({ state: "off" });
      return;
    }

    let cancelled = false;
    let unlisten: UnlistenFn | null = null;
    setStatus({ state: "starting" });

    // Outside the queue, so that other clients are not held behind a provider that is slow.
    const prepare = async (payload: BridgeRequestEvent) => {
      const refresh = beforeEveningRunRef.current;
      if (!refresh || !isEveningRunStart(payload.method, payload.params)) return;
      if (cancelled || !(await mayStartRun(repository, payload.clientId))) return;
      await settleWithin(refresh());
    };

    const onRequest = async (payload: BridgeRequestEvent) => {
      await prepare(payload).catch(() => undefined);
      await requestQueue.run(async () => {
        // A request queued before the bridge was stopped or its token rotated must not run: the
        // client that sent it was authenticated against a configuration that no longer exists.
        if (cancelled) {
          return;
        }
        try {
          const result = await handleBridgeRequest(repository, payload, onBridgeWrite);
          await respond(payload.id, result, null);
        } catch (error) {
          const rpcError =
            error instanceof BridgeRpcError
              ? { code: error.code, message: error.message }
              : { code: INTERNAL_ERROR, message: "Internal error" };
          logDebug("warn", "llm.bridge", "Echec d'une requete MCP", {
            method: payload.method,
            code: rpcError.code,
          });
          await respond(payload.id, null, rpcError).catch(() => undefined);
        }
      });
    };

    void (async () => {
      try {
        // Wait for a previous listener to be stopped: a request it accepted, perhaps with a token
        // since replaced, must not reach the new handler.
        await configureQueue.run(() => Promise.resolve());
        if (cancelled) {
          return;
        }
        const stop = await listen<BridgeRequestEvent>(LLM_BRIDGE_REQUEST_EVENT, (event) => {
          void onRequest(event.payload);
        });
        if (cancelled) {
          stop();
          return;
        }
        unlisten = stop;
        await configureQueue.run(async () => {
          // Read inside the queue: a later start must not be overtaken by an older list.
          const clients = (await repository.listAssistantClients())
            .filter((client) => !client.revokedAt)
            .map((client) => ({ clientId: client.id, tokenHash: client.tokenHash }));
          await invoke("llm_bridge_configure", { enabled: true, port, clients });
        });
        if (!cancelled) {
          setStatus({ state: "running", port });
        }
      } catch (error) {
        if (!cancelled) {
          setStatus({
            state: "error",
            message: typeof error === "string" ? error : "llm_bridge_start_failed",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      unlisten?.();
      void configureQueue
        .run(() => invoke("llm_bridge_configure", { enabled: false, port, clients: [] }))
        .catch(() => undefined);
    };
  }, [repository, browserPreview, allowStart, enabled, port, attempt]);

  return { status, retry };
};
