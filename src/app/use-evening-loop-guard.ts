import { useEffect } from "react";
import { logDebug } from "../lib/debug";
import { readEveningLoop, uninstallEveningLoop } from "../lib/evening-loop";
import type { AppRepository } from "../lib/storage/repository";

/**
 * Removes the scheduled job once it has nothing to do: routines or bridge off, or the work profile.
 * Those switches can change in places that do not know about the job, and a backup can bring back
 * older ones.
 */
export const useEveningLoopGuard = ({
  repository,
  ready,
  allowed,
}: {
  repository: AppRepository | null;
  /** False until the real settings are read: the startup fallback's defaults say "off". */
  ready: boolean;
  allowed: boolean;
}): void => {
  useEffect(() => {
    if (!repository || !ready || allowed) return;
    const remove = async () => {
      if ((await readEveningLoop()).installed) await uninstallEveningLoop(repository);
    };
    void remove().catch((error) =>
      logDebug("warn", "app.evening-loop", "Failed to remove the job", error),
    );
  }, [repository, ready, allowed]);
};
