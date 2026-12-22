import { invoke } from "@tauri-apps/api/core";
import { notifyAssistantClientsChange } from "../app/assistant-clients-change";
import { createAssistantClient, rotateAssistantToken } from "./assistant/clients";
import { logDebug } from "./debug";
import { nowIso } from "./gtd/shared";
import { isTauriRuntime } from "./storage/factory";
import type { AppRepository } from "./storage/repository";

export interface EveningLoopStatus {
  supported: boolean;
  installed: boolean;
  time: string | null;
  /** When the reviews are prepared; null for a job installed before they were. */
  weeklyTime: string | null;
  clientId: string | null;
  port: number | null;
  /** The job runs an older script, or a program it needs is gone. */
  stale: boolean;
  last: { at: string; date: string | null; status: string; seconds: number } | null;
}

const UNSUPPORTED: EveningLoopStatus = {
  supported: false,
  installed: false,
  time: null,
  weeklyTime: null,
  clientId: null,
  port: null,
  stale: false,
  last: null,
};

export const readEveningLoop = async (): Promise<EveningLoopStatus> =>
  isTauriRuntime() ? invoke<EveningLoopStatus>("evening_loop_status") : UNSUPPORTED;

const usableClient = async (repository: AppRepository, id: string | null) =>
  (await repository.listAssistantClients()).find(
    (client) => client.id === id && client.preset === "loop" && !client.revokedAt,
  );

/**
 * Gives the job a client of its own and a fresh token. The token is shown to nobody: the host puts
 * it in the Keychain.
 */
export const installEveningLoop = async (
  repository: AppRepository,
  input: { name: string; time: string; weeklyTime: string; port: number },
): Promise<EveningLoopStatus> => {
  // Fails before a client is created when node or Claude Code is missing.
  await invoke("evening_loop_check");
  const { clientId } = await readEveningLoop();
  const known = await usableClient(repository, clientId);
  const { id, token } = known
    ? { id: known.id, token: await rotateAssistantToken(repository, known.id) }
    : await createAssistantClient(repository, { name: input.name, preset: "loop" }).then(
        ({ client, token }) => ({ id: client.id, token }),
      );
  notifyAssistantClientsChange();
  try {
    return await invoke<EveningLoopStatus>("evening_loop_install", {
      time: input.time,
      weeklyTime: input.weeklyTime,
      port: input.port,
      token,
      clientId: id,
    });
  } catch (error) {
    // The token is new and the job did not take it: leave neither a live client nor a dead job.
    await uninstallEveningLoop(repository, id).catch((failure) =>
      logDebug("warn", "settings.loop", "Failed to clean up", failure),
    );
    throw error;
  }
};

/** Removes the job, its files and the Keychain entry, and revokes the job's client. */
export const uninstallEveningLoop = async (
  repository: AppRepository,
  alsoRevoke?: string,
): Promise<EveningLoopStatus> => {
  if (!isTauriRuntime()) return UNSUPPORTED;
  const { clientId } = await readEveningLoop();
  const status = await invoke<EveningLoopStatus>("evening_loop_uninstall");
  for (const id of new Set([clientId, alsoRevoke ?? null])) {
    const known = await usableClient(repository, id);
    if (!known) continue;
    await repository.updateAssistantClient(known.id, { revokedAt: nowIso() });
    notifyAssistantClientsChange();
  }
  return status;
};

export const runEveningLoopNow = (): Promise<void> => invoke("evening_loop_run_now");

/** The same job, asked for the morning plan. */
export const runMorningPlanNow = (): Promise<void> =>
  invoke("evening_loop_run_now", { morning: true });
