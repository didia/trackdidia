import { useEffect } from "react";
import { reportStartup } from "../lib/desktop-shell";

/**
 * After a start in the tray the window stays hidden, so the host must be told when startup needs
 * the user, and when it went well.
 */
export const useStartupReport = ({
  needsAttention,
  ready,
}: {
  needsAttention: boolean;
  ready: boolean;
}): void => {
  useEffect(() => {
    if (needsAttention) void reportStartup(true);
    else if (ready) void reportStartup(false);
  }, [needsAttention, ready]);
};
