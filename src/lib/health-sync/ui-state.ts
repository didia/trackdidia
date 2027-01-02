/**
 * Pure helpers for the Settings health cards: which state a connection is in, what to send to
 * `connectHealthSource`, and how the last-day preview is built. No React, no I/O.
 */
import {
  mergeHealthRange,
  type HealthConnection,
  type HealthDailyRecord,
  type HealthMergePreferences,
  type HealthMetric,
  type HealthSource,
  type MergedHealthDay,
  type MergedHealthMetric,
} from "../../domain/health";
import { addDays } from "../date";
import type {
  ConnectHealthSourceInput,
  ConnectHealthSourceResult,
  HealthSyncSummary,
} from "./service";

/** Why the whole health section is replaced by an explanation; `null` when it is usable. */
export type HealthSectionGate = "browserPreview" | "workProfile" | "unavailable";

export const getHealthSectionGate = (context: {
  browserPreview: boolean;
  personalProfile: boolean;
  syncAvailable: boolean;
}): HealthSectionGate | null => {
  if (context.browserPreview) return "browserPreview";
  if (!context.personalProfile) return "workProfile";
  return context.syncAvailable ? null : "unavailable";
};

/** What one manual sync did for one source. `warnings` and `error` are UI-safe provider text. */
export interface HealthSyncFeedback {
  outcome: "synced" | "skipped" | "needs_reconnect" | "failed" | "unavailable";
  recordCount: number;
  warnings: string[];
  error: string | null;
}

export const describeHealthSync = (
  summary: HealthSyncSummary | null,
  source: HealthSource,
): HealthSyncFeedback => {
  const result = summary?.results.find((entry) => entry.source === source);
  if (!result) return { outcome: "unavailable", recordCount: 0, warnings: [], error: null };
  return {
    outcome: result.status,
    recordCount: result.recordCount,
    warnings: result.warnings,
    error: result.error,
  };
};

/**
 * The non-fatal notes of a successful connect: the provider's consent warnings (partial scopes)
 * plus the warnings and the error of the first backfill, without repeats.
 */
export const collectHealthConnectNotes = (
  result: Extract<ConnectHealthSourceResult, { ok: true }>,
  source: HealthSource,
): string[] => {
  const backfill = result.sync?.results.find((entry) => entry.source === source);
  return [
    ...new Set([
      ...result.warnings.map((warning) => warning.message),
      ...(backfill?.warnings ?? []),
      ...(backfill?.error ? [backfill.error] : []),
    ]),
  ];
};

export type HealthCardState =
  /** Never connected and no client id saved yet. */
  | "not_configured"
  /** A client id is saved but the source is not connected. */
  | "disconnected"
  | "connected"
  | "needs_reconnect"
  /** Connected, but the last sync failed with a message. */
  | "error";

export const getHealthCardState = (
  connection: HealthConnection,
  clientConfigured: boolean,
): HealthCardState => {
  if (!connection.connected) return clientConfigured ? "disconnected" : "not_configured";
  if (connection.needsReconnect) return "needs_reconnect";
  if (connection.lastSyncStatus === "error" && connection.lastError) return "error";
  return "connected";
};

/**
 * What to pass to `connectHealthSource`. A typed secret goes with the typed id; an empty secret
 * with the already-saved id reuses the vault entry (`{}`); an empty secret with a different or
 * empty id is sent as-is so the service answers with its "both or neither" message instead of the
 * UI silently dropping the id.
 */
export const buildHealthConnectInput = (
  clientIdDraft: string,
  clientSecretDraft: string,
  savedClientId: string,
): ConnectHealthSourceInput => {
  const clientId = clientIdDraft.trim();
  const clientSecret = clientSecretDraft.trim();
  if (!clientSecret && clientId === savedClientId.trim()) return {};
  return { clientId, clientSecret };
};

/**
 * The same rule for the RENPHO account, plus the account to read: an unchanged form reuses the saved
 * entry, any change needs the password again. The password is passed on untrimmed.
 */
export const buildRenphoConnectInput = (
  draft: { email: string; password: string; readAccount: string | null },
  saved: { email: string; readAccount: string | null },
): ConnectHealthSourceInput => {
  const email = draft.email.trim();
  const readAccount = draft.readAccount?.trim() || null;
  const unchanged = email === saved.email.trim() && readAccount === saved.readAccount;
  return !draft.password && email && unchanged
    ? {}
    : { clientId: email, clientSecret: draft.password, readAccount };
};

// ---------------------------------------------------------------------------------------------
// "Dernières données" preview
// ---------------------------------------------------------------------------------------------

export const HEALTH_PREVIEW_DAYS = 7;

export interface HealthPreviewCell<M extends HealthMetric> {
  value: number | null;
  source: HealthSource | null;
  /** The engine's `disagreement` flag, untouched. */
  disagreement: boolean;
  alternatives: MergedHealthMetric<M>["alternatives"];
}

export interface HealthPreviewDay {
  date: string;
  sleepMinutes: HealthPreviewCell<"sleepDuration">;
  steps: HealthPreviewCell<"steps">;
  totalCalories: HealthPreviewCell<"totalCalories">;
}

const cell = <M extends "sleepDuration" | "steps" | "totalCalories">(
  merged: MergedHealthDay | undefined,
  metric: M,
): HealthPreviewCell<M> => {
  const entry = merged?.metrics[metric] as MergedHealthMetric<M> | undefined;
  return {
    value: (entry?.value as number | null | undefined) ?? null,
    source: entry?.chosenSource ?? null,
    disagreement: entry?.disagreement ?? false,
    alternatives: entry?.alternatives ?? [],
  };
};

/** The preview window: `HEALTH_PREVIEW_DAYS` local days ending `today`, as `[from, to]`. */
export const healthPreviewRange = (today: string): { from: string; to: string } => ({
  from: addDays(today, -(HEALTH_PREVIEW_DAYS - 1)),
  to: today,
});

/** Newest day first, one row per day of the window (days without data have empty cells). */
export const buildHealthPreviewDays = (
  records: readonly HealthDailyRecord[],
  today: string,
  preferences: HealthMergePreferences,
): HealthPreviewDay[] => {
  const { from, to } = healthPreviewRange(today);
  const merged = new Map(
    mergeHealthRange(records, from, to, preferences).map((day) => [day.date, day]),
  );
  const days: HealthPreviewDay[] = [];
  for (let offset = 0; offset < HEALTH_PREVIEW_DAYS; offset += 1) {
    const date = addDays(to, -offset);
    const day = merged.get(date);
    days.push({
      date,
      sleepMinutes: cell(day, "sleepDuration"),
      steps: cell(day, "steps"),
      totalCalories: cell(day, "totalCalories"),
    });
  }
  return days;
};

/** `450` → `7 h 30`; `null` → `null`. */
export const formatSleepMinutes = (minutes: number | null): string | null => {
  if (minutes === null) return null;
  const rounded = Math.round(minutes);
  const hours = Math.floor(rounded / 60);
  const rest = String(rounded % 60).padStart(2, "0");
  return `${hours} h ${rest}`;
};
