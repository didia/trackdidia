import { useCallback, useRef } from "react";
import type { AppSettings } from "../domain/types";

/** Who answers as of `from`; whether and what may be sent, as it stands `now`. */
const withProviderOf = (now: AppSettings, from: AppSettings): AppSettings => ({
  ...now,
  aiProvider: from.aiProvider,
  aiClaudeModel: from.aiClaudeModel,
  aiChatgptModel: from.aiChatgptModel,
});

/**
 * Settings for a card that loads by itself. One rule for every request: the AI is the one chosen
 * when the load or the click began, so a switch made while it waits is for later requests, and
 * everything else (AI on or off, memory, data shared) is read when the request leaves.
 *
 * `forRequest` and `forLoad` are called when the work starts and give a reader to call at the
 * moment of sending. `reloadKey` names the only settings an automatic load follows: never who
 * answers, so a switch alone calls no model, and never the bookkeeping the same row carries.
 */
export const useRequestSettings = (settings: AppSettings) => {
  const latest = useRef(settings);
  latest.current = settings;
  // Who was chosen when the period on screen was asked for, until its automatic run takes it.
  const asked = useRef<{ period: string | null; from: AppSettings | null }>({
    period: null,
    from: settings,
  });
  /** Call when a period is asked for, before anything is read for it. */
  const hold = useCallback((period: string) => {
    if (asked.current.period !== period) asked.current = { period, from: latest.current };
  }, []);
  const readerFrom = useCallback(
    (from: AppSettings) => () => withProviderOf(latest.current, from),
    [],
  );
  /** For a click. */
  const forRequest = useCallback(() => readerFrom(latest.current), [readerFrom]);
  /** For the automatic run. `keep` it for a first pass that sends nothing. */
  const forLoad = useCallback(
    (keep = false) => {
      const from = asked.current.from ?? latest.current;
      asked.current.from = keep ? from : null;
      return readerFrom(from);
    },
    [readerFrom],
  );
  const reloadKey = [
    settings.aiEnabled,
    Boolean(settings.aiApiKey.trim()),
    settings.aiPayloadScope,
    settings.aiPulseEnabled,
    Boolean(settings.rescuetimeApiKey.trim()),
  ].join("|");
  return { hold, forRequest, forLoad, reloadKey };
};
