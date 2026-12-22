/**
 * Autonomy a routine earns from your own answers, and loses from your undos. Pure: no model takes
 * part, and nothing rises without your confirmation.
 */
import { addDays, toLocalDateString } from "../../lib/date";
import { ACTION_RETENTION_DAYS } from "./limits";
import { autonomyLevel, EARNABLE_BY_LOOP } from "./policy";
import type { AssistantAction, AssistantActionType, AssistantAutonomyOverrides } from "./types";

export const EARN_MIN_DECIDED = 20;
export const EARN_MIN_UNEDITED_SHARE = 0.9;
export const EARN_CLEAN_DAYS = 14;
export const RETURN_UNDOS = 2;
export const RETURN_DAYS = 7;

const DAY_MS = 86_400_000;

/** When you granted each action type to routines. */
export type AutonomyGrants = Partial<Record<AssistantActionType, string>>;

export const normalizeAutonomyGrants = (value: unknown): AutonomyGrants => {
  if (!value || typeof value !== "object") return {};
  const grants: AutonomyGrants = {};
  for (const type of EARNABLE_BY_LOOP) {
    const at = (value as Record<string, unknown>)[type];
    if (typeof at === "string" && !Number.isNaN(Date.parse(at))) grants[type] = at;
  }
  return grants;
};

const ofRoutines = (
  actions: readonly AssistantAction[],
  type: AssistantActionType,
  routineIds: ReadonlySet<string>,
) => actions.filter((action) => action.actionType === type && routineIds.has(action.clientId));

/** Two undos within a week of each other, after the grant: back to proposing. */
export const hasReturned = (
  type: AssistantActionType,
  grantedAt: string,
  actions: readonly AssistantAction[],
  routineIds: ReadonlySet<string>,
): boolean => {
  const undos = ofRoutines(actions, type, routineIds)
    .flatMap((action) =>
      action.undoneAt && action.undoneAt >= grantedAt ? [Date.parse(action.undoneAt)] : [],
    )
    .sort((a, b) => a - b);
  return undos.some(
    (at, index) => index >= RETURN_UNDOS - 1 && at - undos[index - 1] < RETURN_DAYS * DAY_MS,
  );
};

export const returnedToPropose = (
  grants: AutonomyGrants,
  actions: readonly AssistantAction[],
  routineIds: ReadonlySet<string>,
): AssistantActionType[] =>
  EARNABLE_BY_LOOP.filter((type) => {
    const grantedAt = grants[type];
    return grantedAt !== undefined && hasReturned(type, grantedAt, actions, routineIds);
  });

/**
 * The overrides in effect: your own, plus the grants still standing. A grant lasts as long as the
 * undos that could end it are kept, so that an old refusal is never forgotten in its favour.
 */
export const overridesWithGrants = (input: {
  overrides: AssistantAutonomyOverrides;
  grants: AutonomyGrants;
  actions: readonly AssistantAction[];
  routineIds: ReadonlySet<string>;
  now: string;
}): AssistantAutonomyOverrides => {
  const { overrides, grants, actions, routineIds, now } = input;
  const oldest = new Date(Date.parse(now) - ACTION_RETENTION_DAYS * DAY_MS).toISOString();
  const loop = { ...overrides.loop };
  for (const type of EARNABLE_BY_LOOP) {
    const grantedAt = grants[type];
    if (grantedAt && grantedAt > oldest && !hasReturned(type, grantedAt, actions, routineIds)) {
      // A level you lowered yourself stays lowered.
      loop[type] ??= "report";
    }
  }
  return { ...overrides, loop };
};

export interface AutonomyOffer {
  actionType: AssistantActionType;
  decided: number;
  accepted: number;
}

/**
 * What a routine could now be allowed to do by itself: 20 answers or more, 90% accepted as they
 * were, and nothing of that kind undone for 14 days.
 */
export const autonomyOffers = (input: {
  actions: readonly AssistantAction[];
  overrides: AssistantAutonomyOverrides;
  routineIds: ReadonlySet<string>;
  today: string;
}): AutonomyOffer[] => {
  const { actions, overrides, routineIds, today } = input;
  const clean = addDays(today, -(EARN_CLEAN_DAYS - 1));
  return EARNABLE_BY_LOOP.flatMap((actionType) => {
    if (autonomyLevel(actionType, "loop", overrides) !== "propose") return [];
    const own = ofRoutines(actions, actionType, routineIds);
    if (own.some((action) => action.undoneAt && toLocalDateString(action.undoneAt) >= clean)) {
      return [];
    }
    const decided = own.filter(
      (action) =>
        action.decidedAt &&
        (action.status === "accepted" ||
          action.status === "dismissed" ||
          action.status === "undone"),
    );
    const accepted = decided.filter(
      (action) => action.status !== "dismissed" && !action.edited,
    ).length;
    return decided.length >= EARN_MIN_DECIDED &&
      accepted >= decided.length * EARN_MIN_UNEDITED_SHARE
      ? [{ actionType, decided: decided.length, accepted }]
      : [];
  });
};
