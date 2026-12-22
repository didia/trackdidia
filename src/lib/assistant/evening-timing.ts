/**
 * When the evening screen was started and closed, kept by this device only: it is read by "Bilan de
 * l'assistant" and nothing else.
 */
import {
  closedEvening,
  type EveningTiming,
  normalizeEveningTimings,
  openedEvening,
} from "../../domain/assistant/measures";
import { logDebug } from "../debug";

export const EVENING_TIMINGS_KEY = "trackdidia.assistant.evening-timings";

export const readEveningTimings = (): EveningTiming[] => {
  try {
    return normalizeEveningTimings(JSON.parse(localStorage.getItem(EVENING_TIMINGS_KEY) ?? "[]"));
  } catch {
    return [];
  }
};

const write = (timings: EveningTiming[]): void => {
  try {
    localStorage.setItem(EVENING_TIMINGS_KEY, JSON.stringify(timings));
  } catch (error) {
    logDebug("warn", "evening.timing", "Failed to note the evening time", error);
  }
};

export const noteEveningActivity = (date: string, at = new Date().toISOString()): void =>
  write(openedEvening(readEveningTimings(), date, at));

export const noteEveningClosed = (date: string, at = new Date().toISOString()): void =>
  write(closedEvening(readEveningTimings(), date, at));
