/** A day that fits: work placed into the time you really have. Pure. */
import { toLocalDateString } from "../lib/date";
import type { BusyRange } from "./busy";

export interface WorkHours {
  /** Days worked, 0 = Sunday. */
  days: number[];
  /** Local `HH:mm`. */
  start: string;
  end: string;
}

/** An order for the day someone proposed: the assistant, checked by the engine. */
export interface DayPlanProposal {
  date: string;
  taskIds: string[];
  note: string;
}

export const defaultWorkHours = (): WorkHours => ({
  days: [1, 2, 3, 4, 5],
  start: "09:00",
  end: "17:00",
});

export const defaultDayPlanProposal = (): DayPlanProposal => ({ date: "", taskIds: [], note: "" });

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export const normalizeWorkHours = (value: unknown): WorkHours => {
  const defaults = defaultWorkHours();
  const input = (typeof value === "object" && value !== null ? value : {}) as Partial<WorkHours>;
  return {
    days: Array.isArray(input.days)
      ? [...new Set(input.days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
      : defaults.days,
    start: CLOCK.test(input.start ?? "") ? (input.start as string) : defaults.start,
    end: CLOCK.test(input.end ?? "") ? (input.end as string) : defaults.end,
  };
};

export const normalizeDayPlanProposal = (value: unknown): DayPlanProposal => {
  const input = (typeof value === "object" && value !== null ? value : {}) as DayPlanProposal;
  return {
    date: typeof input.date === "string" ? input.date : "",
    taskIds: Array.isArray(input.taskIds)
      ? input.taskIds.filter((id): id is string => typeof id === "string" && id !== "")
      : [],
    note: typeof input.note === "string" ? input.note : "",
  };
};

/** Share of the free time left unplanned: a day planned to the minute does not hold. */
export const FREE_SHARE = 0.25;
export const BUFFER_MINUTES = 10;
/** Taken for a task with no estimate and nothing to suggest one from. */
export const DEFAULT_TASK_MINUTES = 30;

export interface PlanTask {
  id: string;
  minutes: number;
  /** The minutes are your estimate, not a guess of the app. */
  estimated: boolean;
}

export interface DayPlanBlock {
  taskId: string;
  /** ISO instants. */
  start: string;
  end: string;
  minutes: number;
  estimated: boolean;
}

export interface DayPlanLeftOver {
  taskId: string;
  minutes: number;
  /** `capacity`: the day is full enough. `slot`: no free stretch is long enough. */
  reason: "capacity" | "slot";
}

export interface DayPlan {
  /** False on a day you do not work. */
  workday: boolean;
  /** Nothing of the work hours is left that day (or they are not valid): nothing can be placed. */
  over: boolean;
  blocks: DayPlanBlock[];
  leftOver: DayPlanLeftOver[];
  freeMinutes: number;
  /** What may be planned: the free time less the share kept free. */
  capacityMinutes: number;
  plannedMinutes: number;
}

interface Slot {
  from: number;
  to: number;
}

const MINUTE = 60_000;
const at = (date: string, clock: string): number => new Date(`${date}T${clock}:00`).getTime();
const length = (slot: Slot): number => Math.floor((slot.to - slot.from) / MINUTE);

/** What is left of a window once the busy times are taken out. */
const freeSlots = (window: Slot, busy: readonly BusyRange[]): Slot[] => {
  let slots = [window];
  for (const range of busy) {
    const from = Date.parse(range.start);
    const to = Date.parse(range.end);
    slots = slots.flatMap((slot) => {
      if (to <= slot.from || from >= slot.to) return [slot];
      return [
        { from: slot.from, to: from },
        { from: to, to: slot.to },
      ].filter((part) => part.to > part.from);
    });
  }
  return slots;
};

export interface DayPlanInput {
  date: string;
  now: Date;
  workHours: WorkHours;
  busy: readonly BusyRange[];
  /** In the order they should be done. */
  tasks: readonly PlanTask[];
}

/**
 * Places tasks, in the order given, into the free time of the day. A task is never cut in two; what
 * does not fit is named rather than squeezed in.
 */
export const buildDayPlan = ({ date, now, workHours, busy, tasks }: DayPlanInput): DayPlan => {
  const workday = workHours.days.includes(new Date(`${date}T12:00:00`).getDay());
  let from = at(date, workHours.start);
  // Today, only what is still ahead counts, from the next five minutes.
  if (date === toLocalDateString(now)) {
    from = Math.max(from, Math.ceil(now.getTime() / (5 * MINUTE)) * 5 * MINUTE);
  }
  const window = { from, to: at(date, workHours.end) };
  const slots = workday && window.to > window.from ? freeSlots(window, busy) : [];
  const freeMinutes = slots.reduce((total, slot) => total + length(slot), 0);
  const capacityMinutes = Math.floor(freeMinutes * (1 - FREE_SHARE));

  const blocks: DayPlanBlock[] = [];
  const leftOver: DayPlanLeftOver[] = [];
  let plannedMinutes = 0;
  for (const task of tasks) {
    const { id: taskId, minutes, estimated } = task;
    if (plannedMinutes + minutes > capacityMinutes) {
      leftOver.push({ taskId, minutes, reason: "capacity" });
      continue;
    }
    const slot = slots.find((candidate) => length(candidate) >= minutes);
    if (!slot) {
      leftOver.push({ taskId, minutes, reason: "slot" });
      continue;
    }
    const end = slot.from + minutes * MINUTE;
    blocks.push({
      taskId,
      start: new Date(slot.from).toISOString(),
      end: new Date(end).toISOString(),
      minutes,
      estimated,
    });
    slot.from = end + BUFFER_MINUTES * MINUTE;
    plannedMinutes += minutes;
  }
  blocks.sort((left, right) => left.start.localeCompare(right.start));
  const over = window.to <= window.from;
  return { workday, over, blocks, leftOver, freeMinutes, capacityMinutes, plannedMinutes };
};
