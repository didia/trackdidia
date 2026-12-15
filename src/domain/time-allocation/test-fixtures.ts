/** Synthetic data for the allocation tests. Every name here is made up. */
import type { ActivityRow, AllocationDayInput, TimeAllocationRule, TimeEntry } from "./types";

export const TEST_DATE = "2026-11-10";
export const TEST_ZONE = "America/Toronto";

/** `time` is `HH:MM` wall time on `date`. */
export const row = (
  time: string,
  activity: string,
  document = "No Details",
  options: { seconds?: number; category?: string; date?: string } = {},
): ActivityRow => ({
  wallTime: `${options.date ?? TEST_DATE}T${time}:00`,
  seconds: options.seconds ?? 300,
  people: 1,
  activity,
  document,
  category: options.category ?? "General Software Development",
  productivity: 2,
});

/** One full row per 5-minute slot, `count` slots from `start`. */
export const rows = (
  start: string,
  count: number,
  activity: string,
  document = "No Details",
  options: { seconds?: number; category?: string; date?: string } = {},
): ActivityRow[] => {
  const [hours, minutes] = start.split(":").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const total = hours * 60 + minutes + index * 5;
    const time = `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    return row(time, activity, document, options);
  });
};

export const rule = (
  field: TimeAllocationRule["field"],
  pattern: string,
  projectId: string | null,
  extra: Partial<TimeAllocationRule> = {},
): TimeAllocationRule => ({
  id: `rule:${field}:${pattern}`,
  field,
  pattern,
  action: "assign",
  projectId,
  taskId: null,
  enabled: true,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  ...extra,
});

export const entry = (
  startAt: string,
  endAt: string,
  projectId: string | null,
  signals: Record<string, number> = {},
  extra: Partial<TimeEntry> = {},
): TimeEntry => ({
  id: `entry:${startAt}`,
  date: startAt.slice(0, 10),
  startAt,
  endAt,
  projectId,
  taskId: null,
  kind: "work",
  reason: "manual",
  reasonDetail: "",
  confidence: "high",
  signals,
  evidence: null,
  batchId: "batch:test",
  createdAt: startAt,
  updatedAt: startAt,
  ...extra,
});

export const PROJECTS = [
  { id: "p-atlas", title: "Atlas", status: "active" },
  { id: "p-borealis", title: "Borealis", status: "active" },
  { id: "p-ic", title: "IC Coding", status: "active" },
];

export const dayInput = (overrides: Partial<AllocationDayInput> = {}): AllocationDayInput => ({
  date: TEST_DATE,
  today: "2026-12-10",
  timeZone: TEST_ZONE,
  recentDays: 7,
  rows: [],
  projects: PROJECTS,
  tasks: [],
  dayTaskIds: [],
  pomodoro: [],
  commits: [],
  rules: [],
  entries: [],
  history: [],
  ...overrides,
});
