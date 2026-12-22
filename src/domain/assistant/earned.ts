/**
 * Autonomy a routine earns from your own answers, and loses from your undos. Pure: no model takes
 * part, and nothing rises without your confirmation.
 */
import { addDays, toLocalDateString } from "../../lib/date";
import { ACTION_RETENTION_DAYS, PROPOSAL_DAYS, UNDO_RETENTION_DAYS } from "./limits";
import { autonomyLevel, EARNABLE_BY_LOOP } from "./policy";
import type { AssistantAction, AssistantActionType, AssistantAutonomyOverrides } from "./types";

export const EARN_MIN_DECIDED = 20;
export const EARN_MIN_UNEDITED_SHARE = 0.9;
export const EARN_CLEAN_DAYS = 14;
export const RETURN_UNDOS = 2;
export const RETURN_DAYS = 7;

const DAY_MS = 86_400_000;

/**
 * A grant lapses while every undo that could have ended it is still in the journal: such an undo can
 * be on a proposal made up to the two delays before the grant.
 */
export const GRANT_DAYS = ACTION_RETENTION_DAYS - UNDO_RETENTION_DAYS - PROPOSAL_DAYS;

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

/** When the last two undos within a week of each other happened, counting those from `since` on. */
export const lossAt = (
  type: AssistantActionType,
  actions: readonly AssistantAction[],
  routineIds: ReadonlySet<string>,
  since = "",
): string | null => {
  const undos = ofRoutines(actions, type, routineIds)
    .flatMap((action) => (action.undoneAt && action.undoneAt >= since ? [action.undoneAt] : []))
    .sort();
  const closing = undos.filter(
    (at, index) =>
      index >= RETURN_UNDOS - 1 &&
      Date.parse(at) - Date.parse(undos[index - RETURN_UNDOS + 1]) < RETURN_DAYS * DAY_MS,
  );
  return closing.at(-1) ?? null;
};

/** Two undos within a week of each other, after the grant: back to proposing. */
export const hasReturned = (
  type: AssistantActionType,
  grantedAt: string,
  actions: readonly AssistantAction[],
  routineIds: ReadonlySet<string>,
): boolean => lossAt(type, actions, routineIds, grantedAt) !== null;

export const returnedToPropose = (
  grants: AutonomyGrants,
  actions: readonly AssistantAction[],
  routineIds: ReadonlySet<string>,
): AssistantActionType[] =>
  EARNABLE_BY_LOOP.filter((type) => {
    const grantedAt = grants[type];
    return grantedAt !== undefined && hasReturned(type, grantedAt, actions, routineIds);
  });

/** The grants that hold now: neither lapsed nor lost to undos. */
export const standingGrants = (input: {
  grants: AutonomyGrants;
  actions: readonly AssistantAction[];
  routineIds: ReadonlySet<string>;
  now: string;
}): AssistantActionType[] => {
  const { grants, actions, routineIds, now } = input;
  const oldest = new Date(Date.parse(now) - GRANT_DAYS * DAY_MS).toISOString();
  return EARNABLE_BY_LOOP.filter((type) => {
    const grantedAt = grants[type];
    return (
      grantedAt !== undefined &&
      grantedAt > oldest &&
      !hasReturned(type, grantedAt, actions, routineIds)
    );
  });
};

/** The overrides in effect: your own, plus the grants still standing. */
export const overridesWithGrants = (input: {
  overrides: AssistantAutonomyOverrides;
  grants: AutonomyGrants;
  actions: readonly AssistantAction[];
  routineIds: ReadonlySet<string>;
  now: string;
}): AssistantAutonomyOverrides => {
  const loop = { ...input.overrides.loop };
  for (const type of standingGrants(input)) {
    // A level you lowered yourself stays lowered.
    loop[type] ??= "report";
  }
  return { ...input.overrides, loop };
};

export interface AutonomyOffer {
  actionType: AssistantActionType;
  decided: number;
  accepted: number;
}

/**
 * What a routine could now be allowed to do by itself: 20 answers or more, 90% accepted as they
 * were and kept, and nothing of that kind undone for 14 days. Answers given before autonomy was
 * lost or taken back no longer count.
 */
export const autonomyOffers = (input: {
  actions: readonly AssistantAction[];
  overrides: AssistantAutonomyOverrides;
  routineIds: ReadonlySet<string>;
  /** When you took a kind back: only later answers count. */
  resets: AutonomyGrants;
  today: string;
}): AutonomyOffer[] => {
  const { actions, overrides, routineIds, resets, today } = input;
  const clean = addDays(today, -(EARN_CLEAN_DAYS - 1));
  return EARNABLE_BY_LOOP.flatMap((actionType) => {
    if (autonomyLevel(actionType, "loop", overrides) !== "propose") return [];
    const own = ofRoutines(actions, actionType, routineIds);
    if (own.some((action) => action.undoneAt && toLocalDateString(action.undoneAt) >= clean)) {
      return [];
    }
    const lost = lossAt(actionType, actions, routineIds) ?? "";
    const reset = resets[actionType] ?? "";
    const floor = lost > reset ? lost : reset;
    const decided = own.filter(
      (action) =>
        action.decidedAt &&
        action.decidedAt > floor &&
        (action.status === "accepted" ||
          action.status === "dismissed" ||
          action.status === "undone"),
    );
    // Accepted and then undone was not a yes.
    const accepted = decided.filter(
      (action) => action.status === "accepted" && !action.edited,
    ).length;
    return decided.length >= EARN_MIN_DECIDED &&
      accepted >= decided.length * EARN_MIN_UNEDITED_SHARE
      ? [{ actionType, decided: decided.length, accepted }]
      : [];
  });
};
