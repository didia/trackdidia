import type {
  AiMessage,
  AppSettings,
  CoachPulseResult,
  CoachPulseStance,
  DailyEntry,
} from "../../domain/types";
import { routineRan } from "../assistant/routine-ran";
import { nowIso } from "../gtd/shared";
import type { AppRepository } from "../storage/repository";
import type { CoachPulseService } from "./coach-pulse-service";
import { resolveDailySnapshotInputs } from "./context/preview";
import { resolveDueCommitmentsOnClose } from "./memory/lifecycle";
import { parseSlotHourFromScopeKey, resolvePulseSlots } from "./pulse/slot-resolution";
import { aiPauseNotice, isAiConfigured } from "./gateway";

const latestPulseMessage = (
  messages: AiMessage[],
  predicate: (message: AiMessage) => boolean,
): AiMessage | null => {
  const matches = messages
    .filter((message) => Boolean(message.bodyJson) && predicate(message))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));

  return matches[0] ?? null;
};

/** Latest scheduled pulse message for a day (excludes evening `close`). */
export const latestScheduledPulseMessage = (messages: AiMessage[]): AiMessage | null =>
  latestPulseMessage(messages, (message) => Boolean(message.stance && message.stance !== "close"));

/** Latest successful evening `close` pulse for a day. Failed/skipped rows are not reused. */
export const latestClosePulseMessage = (messages: AiMessage[]): AiMessage | null =>
  latestPulseMessage(messages, (message) => message.stance === "close" && message.status === "ok");

export const loadLatestCoachPulseForDate = async (
  repository: AppRepository,
  coachService: CoachPulseService,
  date: string,
): Promise<CoachPulseResult | null> => {
  const messages = await repository.listAiMessagesForDate(date);
  const latest = latestScheduledPulseMessage(messages);

  if (!latest) {
    return null;
  }

  return coachService.resultFromMessage(repository, latest);
};

export const loadLatestClosePulseForDate = async (
  repository: AppRepository,
  coachService: CoachPulseService,
  date: string,
): Promise<CoachPulseResult | null> => {
  const messages = await repository.listAiMessagesForDate(date);
  const latest = latestClosePulseMessage(messages);

  if (!latest) {
    return null;
  }

  return coachService.resultFromMessage(repository, latest);
};

export interface CoachPulseLoaderDeps {
  repository: AppRepository;
  coachService: CoachPulseService;
  settings: AppSettings;
  /** The settings as they stand when a call leaves, after the waits before it. */
  settingsAtCall?: () => AppSettings;
}

export interface PassiveCoachPulseRequest {
  entry: DailyEntry;
  /** `open` covers the morning/scheduled pulse surface; `close` the evening closure. */
  stance: "open" | "close";
  /** Called with each progressively better result (stored, local, then AI). */
  publish: (result: CoachPulseResult) => void;
  /** Checked after every await; when false the loader stops without publishing. */
  isCurrent: () => boolean;
  /** Called when a routine prepared this moment, so the coach writes nothing until asked. */
  onSilent?: () => void;
}

/**
 * Passive (on page open) coach loading: stored pulse, else a local brief, else AI.
 * - open: a stored pulse wins and stops; otherwise a local brief is published and, unless
 *   the pulse engine owns persistence (`aiPulseEnabled`) or AI is not configured, the AI
 *   pulse replaces it.
 * - close: resolves due commitments, publishes a stored close pulse and stops; when nothing
 *   is stored it stays silent if a routine prepared the evening (`onSilent`), and otherwise builds
 *   through the AI (configured) or a local brief (not configured).
 * Errors propagate to the caller.
 */
export const loadPassiveCoachPulse = async (
  { repository, coachService, settings, settingsAtCall = () => settings }: CoachPulseLoaderDeps,
  { entry, stance, publish, isCurrent, onSilent }: PassiveCoachPulseRequest,
): Promise<void> => {
  if (stance === "close") {
    await resolveDueCommitmentsOnClose(repository, entry.date, entry, nowIso());

    const stored = await loadLatestClosePulseForDate(repository, coachService, entry.date);
    if (!isCurrent()) {
      return;
    }
    if (stored) {
      // A stored close pulse stays as-is until the user regenerates; no hash re-check.
      publish(stored);
      return;
    }
    // The routine prepared this evening: the coach adds no text of its own.
    const silent = await routineRan(repository, "evening", entry.date);
    if (!isCurrent()) {
      return;
    }
    if (silent) {
      onSilent?.();
      return;
    }

    const snapshotInputs = await resolveDailySnapshotInputs(repository, entry.date, {
      skipRescueTimeFetch: true,
    });
    if (!isCurrent()) {
      return;
    }

    if (!isAiConfigured(settings)) {
      const localResult = await coachService.buildPulse(repository, {
        stance: "close",
        entry,
        settings: settingsAtCall(),
        snapshotInputs,
        trigger: "auto",
        localOnly: true,
      });
      if (isCurrent()) {
        publish(localResult);
      }
      return;
    }

    const aiResult = await coachService.buildPulse(repository, {
      stance: "close",
      entry,
      settings: settingsAtCall(),
      snapshotInputs,
      trigger: "auto",
    });
    if (isCurrent()) {
      publish(aiResult);
    }
    return;
  }

  const stored = await loadLatestCoachPulseForDate(repository, coachService, entry.date);
  if (!isCurrent()) {
    return;
  }
  // The scheduler stores nothing while it waits for a plan limit, so the reason is added here.
  const held = settings.aiPulseEnabled && isAiConfigured(settings) && aiPauseNotice(settings);
  // A pause covers the whole provider: it concerns this card only if a slot is really waiting.
  // Before that, a retry would answer the slot ahead of its time.
  const waitingNotice =
    held && (await dueScheduledSlot(repository, settings, entry.date)) ? held : null;
  if (!isCurrent()) {
    return;
  }
  const withNotice = (result: CoachPulseResult) =>
    waitingNotice ? { ...result, warning: waitingNotice, slotWaiting: true } : result;
  if (stored) {
    publish(withNotice(stored));
    return;
  }

  const fastInputs = await resolveDailySnapshotInputs(repository, entry.date, {
    skipRescueTimeFetch: true,
    entry,
  });
  const localResult = await coachService.buildPulse(repository, {
    stance: "open",
    entry,
    settings: settingsAtCall(),
    snapshotInputs: fastInputs,
    trigger: "auto",
    localOnly: true,
  });
  if (!isCurrent()) {
    return;
  }
  publish(withNotice(localResult));

  // Scheduled pulses own persistence when the pulse engine is enabled.
  if (settings.aiPulseEnabled || !isAiConfigured(settings)) {
    return;
  }

  const fullInputs = await resolveDailySnapshotInputs(repository, entry.date, { entry });
  const aiResult = await coachService.buildPulse(repository, {
    stance: "open",
    entry,
    settings: settingsAtCall(),
    snapshotInputs: fullInputs,
    trigger: "auto",
  });
  if (isCurrent()) {
    publish(aiResult);
  }
};

export interface ExplicitCoachPulseRequest {
  entry: DailyEntry;
  stance: "open" | "close";
  trigger: "auto" | "explicit";
  bypassCache?: boolean;
  skipRescueTimeFetch?: boolean;
  /** Open-stance only: overrides the stance of the latest stored pulse. */
  pulseStance?: CoachPulseStance;
  slotHour?: number;
  /** A scheduled pulse is waiting for a plan limit: answer that one, not the stored one. */
  heldSlot?: boolean;
}

/** The slot the scheduler has not stored yet, which is the one it is holding. */
const dueScheduledSlot = async (repository: AppRepository, settings: AppSettings, date: string) => {
  const messages = await repository.listAiMessagesForDate(date);
  return resolvePulseSlots({
    date,
    nowIso: nowIso(),
    slotHours: settings.aiPulseSlots,
    firstOpenAtIso: settings.aiPulseFirstOpenAt[date] ?? null,
    processedScopeKeys: new Set(messages.map((message) => message.scopeKey)),
  }).dueSlot;
};

/**
 * Explicit refresh. On the open surface the stance and slot default to the latest stored
 * scheduled pulse so a refresh keeps its slot; the close surface always uses `close`.
 */
export const refreshCoachPulse = async (
  { repository, coachService, settings, settingsAtCall = () => settings }: CoachPulseLoaderDeps,
  request: ExplicitCoachPulseRequest,
): Promise<CoachPulseResult> => {
  const { entry } = request;

  if (request.stance === "close") {
    const snapshotInputs = await resolveDailySnapshotInputs(repository, entry.date);
    return coachService.buildPulse(repository, {
      stance: "close",
      entry,
      settings: settingsAtCall(),
      snapshotInputs,
      trigger: request.trigger,
      bypassCache: request.bypassCache ?? false,
    });
  }

  const snapshotInputs = await resolveDailySnapshotInputs(repository, entry.date, {
    skipRescueTimeFetch: request.skipRescueTimeFetch ?? false,
    entry,
  });
  const latest = await loadLatestCoachPulseForDate(repository, coachService, entry.date);
  const held = request.heldSlot ? await dueScheduledSlot(repository, settings, entry.date) : null;
  // Answered since the card said it was waiting: show that, rather than send an older one again.
  if (request.heldSlot && !held && latest) return latest;
  const stance = request.pulseStance ?? held?.stance ?? latest?.pulse.stance ?? "open";
  const slotHour =
    request.slotHour ??
    held?.hour ??
    (latest ? parseSlotHourFromScopeKey(latest.message.scopeKey) : undefined);

  return coachService.buildPulse(repository, {
    stance,
    entry,
    settings: settingsAtCall(),
    snapshotInputs,
    trigger: request.trigger,
    bypassCache: request.bypassCache ?? false,
    slotHour,
  });
};
