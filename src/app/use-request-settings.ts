import { useRef } from "react";
import type { AppSettings } from "../domain/types";

/**
 * Settings for a card that loads by itself. `latest` is what a request reads, once, when it starts.
 * `reloadKey` names the only settings an automatic load follows: never who answers, so a switch
 * alone calls no model, and never the bookkeeping that the same settings row carries.
 */
export const useRequestSettings = (settings: AppSettings) => {
  const latest = useRef(settings);
  latest.current = settings;
  const reloadKey = [
    settings.aiEnabled,
    Boolean(settings.aiApiKey.trim()),
    settings.aiPayloadScope,
    settings.aiPulseEnabled,
    Boolean(settings.rescuetimeApiKey.trim()),
  ].join("|");
  return { latest, reloadKey };
};
