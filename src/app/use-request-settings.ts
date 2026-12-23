import { useMemo, useRef } from "react";
import type { AppSettings } from "../domain/types";

/**
 * Settings for a card that loads by itself. `latest` is what a request must use. `reloadKey` is what
 * the automatic load may depend on: it ignores who answers, so a switch alone never calls a model.
 */
export const useRequestSettings = (settings: AppSettings) => {
  const latest = useRef(settings);
  latest.current = settings;
  const reloadKey = useMemo(
    () =>
      JSON.stringify({ ...settings, aiProvider: null, aiClaudeModel: null, aiChatgptModel: null }),
    [settings],
  );
  return { latest, reloadKey };
};
