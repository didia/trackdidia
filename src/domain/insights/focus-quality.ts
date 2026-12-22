import { t } from "../../i18n";
import type { PomodoroSegment, PomodoroSessionDetails } from "../types";
import { FOCUS_CANCEL_WATCH, FOCUS_SWITCHES_WATCH, MIN_FOCUS_SAMPLE } from "./constants";

export type FocusQualityFindingKind =
  | "focus_fragmentation"
  | "focus_cancel_ratio"
  | "focus_off_list";

export interface FocusQualityFinding {
  kind: FocusQualityFindingKind;
  severity: "watch" | "info";
  value: number;
  threshold: number | null;
  sampleSize: number;
  meaningful: boolean;
  label: string;
}

/** Milliseconds a segment covers, an open one being capped at `now`. */
export const segmentDurationMs = (segment: PomodoroSegment, now: string): number => {
  const start = Date.parse(segment.startedAt);
  const end = Date.parse(segment.endedAt ?? now);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? end - start : 0;
};

/** What a segment was spent on: a task, or a free-form title compared without case. */
export const activityIdentity = (segment: PomodoroSegment): string =>
  segment.taskId
    ? `task:${segment.taskId}`
    : `manual:${(segment.title ?? "").trim().toLowerCase()}`;

/** Positive-duration segments in start order: paused-retarget placeholders are dropped. */
export const workedSegments = (
  session: PomodoroSessionDetails,
  now: string,
): PomodoroSegment[] =>
  session.segments
    .filter((segment) => segmentDurationMs(segment, now) > 0)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));

/** Changes of activity inside one session. A pause then a resume on the same task counts 0. */
export const activitySwitches = (session: PomodoroSessionDetails, now: string): number => {
  const identities = workedSegments(session, now).map(activityIdentity);
  return identities.filter((identity, index) => index > 0 && identity !== identities[index - 1])
    .length;
};

/** Cross-day Pomodoro findings over the sessions of the window. */
export const computeFocusQualityFindings = (
  sessions: PomodoroSessionDetails[],
  now: string,
): FocusQualityFinding[] => {
  const focus = sessions.filter(
    (session) =>
      session.kind === "focus" && (session.status === "completed" || session.status === "cancelled"),
  );
  const completed = focus.filter((session) => session.status === "completed");
  const cancelled = focus.length - completed.length;

  const meanSwitches =
    completed.length > 0
      ? completed.reduce((sum, session) => sum + activitySwitches(session, now), 0) /
        completed.length
      : 0;
  const cancelRatio = focus.length > 0 ? cancelled / focus.length : 0;

  let manualMs = 0;
  let totalMs = 0;
  for (const session of focus) {
    for (const segment of workedSegments(session, now)) {
      const duration = segmentDurationMs(segment, now);
      totalMs += duration;
      if (!segment.taskId) manualMs += duration;
    }
  }
  const offListShare = totalMs > 0 ? manualMs / totalMs : 0;

  const fragmentationMeaningful = completed.length >= MIN_FOCUS_SAMPLE;
  const cancelMeaningful = focus.length >= MIN_FOCUS_SAMPLE;

  return [
    {
      kind: "focus_fragmentation",
      severity:
        fragmentationMeaningful && meanSwitches >= FOCUS_SWITCHES_WATCH ? "watch" : "info",
      value: meanSwitches,
      threshold: FOCUS_SWITCHES_WATCH,
      sampleSize: completed.length,
      meaningful: fragmentationMeaningful,
      label: t("focusFragmentation", { ns: "insights", value: meanSwitches.toFixed(1) }),
    },
    {
      kind: "focus_cancel_ratio",
      severity: cancelMeaningful && cancelRatio >= FOCUS_CANCEL_WATCH ? "watch" : "info",
      value: cancelRatio,
      threshold: FOCUS_CANCEL_WATCH,
      sampleSize: focus.length,
      meaningful: cancelMeaningful,
      label: t("focusCancelRatio", { ns: "insights", percent: Math.round(cancelRatio * 100) }),
    },
    {
      kind: "focus_off_list",
      severity: "info",
      value: offListShare,
      threshold: null,
      sampleSize: focus.length,
      meaningful: cancelMeaningful,
      label: t("focusOffList", { ns: "insights", percent: Math.round(offListShare * 100) }),
    },
  ];
};
