import type { Task } from "../../domain/types";
import {
  buildPomodoroSessionDetails,
  buildPomodoroState,
  buildPomodoroTaskSummaries,
  computeDailyPomodoroStats,
  createPomodoroSegment,
  createPomodoroSession,
  getPomodoroDurationMs,
  getPomodoroRunningBreakSessionIdsToAutoCompleteWhenReset,
  getPomodoroTiming,
  isPomodoroPlaceholderSegment,
  isPomodoroTaskEligible,
  pauseSession,
  resolveFocusOnTaskAction,
  resumeSession,
  setPomodoroMinutes,
  shouldShowFloatingPomodoro,
  startSession,
  stopSession,
  switchSessionTask,
} from "./engine";

describe("pomodoro session transitions", () => {
  const startedAt = "2026-04-01T09:00:00.000Z";

  it("starts a focus session with a normalized activity title", () => {
    const state = buildPomodoroState([], [], startedAt);
    const transition = startSession(state, { title: "  Planning  " }, startedAt);

    expect(transition.session).toMatchObject({ kind: "focus", cycleIndex: 1 });
    expect(transition.segmentsToUpsert).toMatchObject([{ title: "Planning", taskId: null }]);
  });

  it("clamps a late completion and its open segment to the deadline", () => {
    const session = createPomodoroSession("focus", startedAt, 1);
    const segment = createPomodoroSegment(session.id, startedAt, "task-1");
    const transition = stopSession(session, [segment], "completed", "2026-04-01T10:00:00.000Z");

    expect(transition.session.completedAt).toBe(session.endsAt);
    expect(transition.segmentsToUpsert[0].endedAt).toBe(session.endsAt);
  });

  it("resumes with zero remaining when the old deadline passed and the pause has no stored remainder", () => {
    const session = {
      ...createPomodoroSession("focus", startedAt, 1),
      status: "paused" as const,
      pausedRemainingMs: null,
    };
    const segment = createPomodoroSegment(session.id, startedAt, "task-1");
    const at = "2026-04-01T10:00:00.000Z";
    const transition = resumeSession(session, segment, at);

    expect(transition.session.endsAt).toBe(at);
    expect(transition.segmentsToUpsert).toMatchObject([{ taskId: "task-1", startedAt: at }]);
  });

  it("keeps a same-task switch as a no-op and closes the segment on pause", () => {
    const session = createPomodoroSession("focus", startedAt, 1);
    const segment = createPomodoroSegment(session.id, startedAt, "task-1");
    expect(switchSessionTask(session, [segment], "task-1", "ignored", startedAt)).toBeNull();

    const transition = pauseSession(session, [segment], "2026-04-01T09:10:00.000Z");
    expect(transition.session.pausedRemainingMs).toBe(15 * 60 * 1000);
    expect(transition.segmentsToUpsert[0].endedAt).toBe("2026-04-01T09:10:00.000Z");
  });

  it("retargets a paused focus with a zero-duration placeholder and reopens it on resume", () => {
    const session = createPomodoroSession("focus", startedAt, 1);
    const firstSegment = {
      ...createPomodoroSegment(session.id, startedAt, "task-1"),
      endedAt: "2026-04-01T09:10:00.000Z",
    };
    const pausedSession = {
      ...session,
      status: "paused" as const,
      pausedRemainingMs: 15 * 60 * 1000,
    };
    const switchAt = "2026-04-01T09:12:00.000Z";
    const switchTransition = switchSessionTask(
      pausedSession,
      [firstSegment],
      "task-2",
      null,
      switchAt,
    );

    expect(switchTransition).toMatchObject({
      segmentsToUpsert: [
        {
          taskId: "task-2",
          title: null,
          startedAt: switchAt,
          endedAt: switchAt,
        },
      ],
    });
    const placeholder = switchTransition!.segmentsToUpsert[0];
    expect(isPomodoroPlaceholderSegment(placeholder)).toBe(true);

    const resumeAt = "2026-04-01T09:20:00.000Z";
    const resumeTransition = resumeSession(pausedSession, placeholder, resumeAt);
    expect(resumeTransition.segmentsToUpsert).toMatchObject([
      {
        id: placeholder.id,
        taskId: "task-2",
        startedAt: resumeAt,
        endedAt: null,
      },
    ]);
    expect(resumeTransition.session.endsAt).toBe(
      new Date(new Date(resumeAt).getTime() + 15 * 60 * 1000).toISOString(),
    );
  });

  it("updates or deletes a paused placeholder when switching again", () => {
    const session = {
      ...createPomodoroSession("focus", startedAt, 1),
      status: "paused" as const,
      pausedRemainingMs: 15 * 60 * 1000,
    };
    const firstSegment = {
      ...createPomodoroSegment(session.id, startedAt, "task-1"),
      endedAt: "2026-04-01T09:10:00.000Z",
    };
    const placeholder = {
      ...createPomodoroSegment(session.id, "2026-04-01T09:12:00.000Z", "task-2"),
      endedAt: "2026-04-01T09:12:00.000Z",
    };

    const update = switchSessionTask(
      session,
      [firstSegment, placeholder],
      "task-3",
      null,
      "2026-04-01T09:13:00.000Z",
    );
    expect(update).toMatchObject({
      segmentsToUpsert: [{ id: placeholder.id, taskId: "task-3" }],
    });
    expect(update?.segmentIdsToDelete).toBeUndefined();

    const revert = switchSessionTask(
      session,
      [firstSegment, { ...placeholder, taskId: "task-3" }],
      "task-1",
      null,
      "2026-04-01T09:14:00.000Z",
    );
    expect(revert).toEqual({
      session,
      segmentsToUpsert: [],
      segmentIdsToDelete: [placeholder.id],
    });
  });

  it("keeps summary seconds on the pre-pause task when a paused placeholder is present", () => {
    const session = createPomodoroSession("focus", startedAt, 1);
    session.status = "paused";
    const realSegment = {
      ...createPomodoroSegment(session.id, startedAt, "task-1"),
      endedAt: "2026-04-01T09:10:00.000Z",
    };
    const placeholder = {
      ...createPomodoroSegment(session.id, "2026-04-01T09:12:00.000Z", "task-2"),
      endedAt: "2026-04-01T09:12:00.000Z",
    };
    const summaries = buildPomodoroTaskSummaries(
      [session],
      [realSegment, placeholder],
      [taskFixture({ id: "task-1" }), taskFixture({ id: "task-2", title: "Autre" })],
      session.date,
      "2026-04-01T09:20:00.000Z",
    );

    expect(summaries).toEqual([
      expect.objectContaining({ taskId: "task-1", totalSeconds: 10 * 60 }),
    ]);
  });

  it("resolves focus-on-task actions from the active session", () => {
    expect(resolveFocusOnTaskAction(null, "task-1")).toEqual({ type: "start" });
    expect(
      resolveFocusOnTaskAction(
        { kind: "focus", status: "running", activeTaskId: "task-1" },
        "task-1",
      ),
    ).toEqual({ type: "noop" });
    expect(
      resolveFocusOnTaskAction(
        { kind: "focus", status: "paused", activeTaskId: "task-2" },
        "task-1",
      ),
    ).toEqual({ type: "switch" });
    expect(
      resolveFocusOnTaskAction(
        { kind: "short_break", status: "running", activeTaskId: null },
        "task-1",
      ),
    ).toEqual({ type: "complete_break_then_start" });
  });
});

const taskFixture = (overrides: Partial<Task> = {}): Task => ({
  id: "task-1",
  title: "Rédiger le plan",
  notes: "",
  status: "active",
  bucket: "next_action",
  contextIds: [],
  projectId: null,
  parentTaskId: null,
  scheduledFor: null,
  deadline: null,
  recurringTemplateId: null,
  recurrenceDueDate: null,
  isRecurringInstance: false,
  completedAt: null,
  recurrenceGroupId: null,
  pendingPastRecurrences: 0,
  plannedOrder: null,
  source: "manual",
  sourceExternalId: null,
  sourceUrl: null,
  createdAt: "2026-04-01T10:00:00.000Z",
  updatedAt: "2026-04-01T10:00:00.000Z",
  ...overrides,
});

describe("pomodoro engine", () => {
  it("treats only active next actions as eligible pomodoro choices", () => {
    expect(isPomodoroTaskEligible(taskFixture())).toBe(true);
    expect(isPomodoroTaskEligible(taskFixture({ bucket: "scheduled" }))).toBe(false);
    expect(isPomodoroTaskEligible(taskFixture({ bucket: "inbox" }))).toBe(false);
    expect(isPomodoroTaskEligible(taskFixture({ status: "completed" }))).toBe(false);
  });

  it("calculates running and paused timing at the focus completion boundary", () => {
    const running = createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 1);
    const halfway = new Date("2026-04-01T09:12:30.000Z").getTime();

    expect(getPomodoroTiming(running, halfway)).toEqual({
      remainingMs: 12 * 60 * 1000 + 30 * 1000,
      canCompleteNow: true,
      valid: true,
    });
    expect(
      getPomodoroTiming(
        { ...running, status: "paused", pausedRemainingMs: 30 * 60 * 1000 },
        halfway + 999_999,
      ),
    ).toEqual({
      remainingMs: 25 * 60 * 1000,
      canCompleteNow: false,
      valid: true,
    });
  });

  it("rejects corrupt timing data and never permits break completion", () => {
    const breakSession = createPomodoroSession("short_break", "2026-04-01T09:00:00.000Z", 1);

    expect(getPomodoroTiming({ ...breakSession, endsAt: "not-a-date" }, Date.now())).toEqual({
      remainingMs: 0,
      canCompleteNow: false,
      valid: false,
    });
    expect(
      getPomodoroTiming({ ...breakSession, status: "paused", pausedRemainingMs: -1 }, Date.now()),
    ).toEqual({
      remainingMs: 0,
      canCompleteNow: false,
      valid: false,
    });
    expect(getPomodoroTiming(breakSession, new Date(breakSession.endsAt).getTime())).toEqual({
      remainingMs: 0,
      canCompleteNow: false,
      valid: true,
    });
  });

  it("keeps a running session with a malformed deadline active for recovery", () => {
    const corruptRunning = {
      ...createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 1),
      endsAt: "not-a-date",
    };

    const state = buildPomodoroState([corruptRunning], [], "2026-04-01T10:00:00.000Z");

    expect(state.activeSession).toMatchObject({
      id: corruptRunning.id,
      status: "running",
      endsAt: "not-a-date",
    });
  });

  it("chains focus sessions toward a long break after the fourth focus", () => {
    const sessions = [
      {
        ...createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 1),
        status: "completed" as const,
        completedAt: "2026-04-01T09:25:00.000Z",
        endsAt: "2026-04-01T09:25:00.000Z",
      },
      {
        ...createPomodoroSession("short_break", "2026-04-01T09:25:00.000Z", 1),
        status: "completed" as const,
        completedAt: "2026-04-01T09:30:00.000Z",
        endsAt: "2026-04-01T09:30:00.000Z",
      },
      {
        ...createPomodoroSession("focus", "2026-04-01T09:30:00.000Z", 2),
        status: "completed" as const,
        completedAt: "2026-04-01T09:55:00.000Z",
        endsAt: "2026-04-01T09:55:00.000Z",
      },
      {
        ...createPomodoroSession("short_break", "2026-04-01T09:55:00.000Z", 2),
        status: "completed" as const,
        completedAt: "2026-04-01T10:00:00.000Z",
        endsAt: "2026-04-01T10:00:00.000Z",
      },
      {
        ...createPomodoroSession("focus", "2026-04-01T10:00:00.000Z", 3),
        status: "completed" as const,
        completedAt: "2026-04-01T10:25:00.000Z",
        endsAt: "2026-04-01T10:25:00.000Z",
      },
      {
        ...createPomodoroSession("short_break", "2026-04-01T10:25:00.000Z", 3),
        status: "completed" as const,
        completedAt: "2026-04-01T10:30:00.000Z",
        endsAt: "2026-04-01T10:30:00.000Z",
      },
      {
        ...createPomodoroSession("focus", "2026-04-01T10:30:00.000Z", 4),
        status: "completed" as const,
        completedAt: "2026-04-01T10:55:00.000Z",
        endsAt: "2026-04-01T10:55:00.000Z",
      },
    ];

    const state = buildPomodoroState(sessions, [], "2026-04-01T10:56:00.000Z");

    expect(state.activeSession).toBeNull();
    expect(state.nextSessionKind).toBe("long_break");
    expect(state.completedFocusCountInCycle).toBe(4);
  });

  it("tracks active task inside a running focus session", () => {
    const session = createPomodoroSession("focus", "2026-04-01T11:00:00.000Z", 2);
    const firstSegment = {
      ...createPomodoroSegment(session.id, "2026-04-01T11:00:00.000Z", "task-1"),
      endedAt: "2026-04-01T11:10:00.000Z",
    };
    const secondSegment = createPomodoroSegment(session.id, "2026-04-01T11:10:00.000Z", "task-2");

    const details = buildPomodoroSessionDetails([session], [firstSegment, secondSegment]);

    expect(details[0].activeTaskId).toBe("task-2");
    expect(details[0].activeLabel).toBeNull();
    expect(details[0].taskIds).toEqual(["task-1", "task-2"]);
  });

  it("keeps a paused focus session active with its last task", () => {
    const session = {
      ...createPomodoroSession("focus", "2026-04-01T11:00:00.000Z", 2),
      status: "paused" as const,
      pausedRemainingMs: 8 * 60 * 1000,
    };
    const segment = {
      ...createPomodoroSegment(session.id, "2026-04-01T11:00:00.000Z", "task-2"),
      endedAt: "2026-04-01T11:17:00.000Z",
    };

    const details = buildPomodoroSessionDetails([session], [segment]);
    const state = buildPomodoroState([session], [segment], "2026-04-01T12:00:00.000Z");

    expect(details[0].activeTaskId).toBe("task-2");
    expect(state.activeSession?.status).toBe("paused");
    expect(state.nextSessionKind).toBe("short_break");
  });

  it("resets the cycle after more than 25 minutes of inactivity", () => {
    const sessions = [
      {
        ...createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 2),
        status: "completed" as const,
        completedAt: "2026-04-01T09:25:00.000Z",
        endsAt: "2026-04-01T09:25:00.000Z",
      },
    ];

    const state = buildPomodoroState(sessions, [], "2026-04-01T09:51:00.000Z");

    expect(state.activeSession).toBeNull();
    expect(state.nextSessionKind).toBe("focus");
    expect(state.currentCycleIndex).toBe(1);
    expect(state.nextFocusCycleIndex).toBe(1);
    expect(state.completedFocusCountInCycle).toBe(0);
  });

  it("does not restore an earlier cycle when a focus started after the idle gap is cancelled", () => {
    const earlierBreak = {
      ...createPomodoroSession("short_break", "2026-04-01T09:00:00.000Z", 2),
      status: "completed" as const,
      completedAt: "2026-04-01T09:05:00.000Z",
      endsAt: "2026-04-01T09:05:00.000Z",
    };
    const cancelledFocus = {
      ...createPomodoroSession("focus", "2026-04-02T12:00:00.000Z", 1),
      status: "cancelled" as const,
      cancelledAt: "2026-04-02T12:20:00.000Z",
    };
    const now = "2026-04-02T12:20:00.000Z";
    const sessions = [earlierBreak, cancelledFocus];

    const state = buildPomodoroState(sessions, [], now);

    expect(state.activeSession).toBeNull();
    expect(state.nextSessionKind).toBe("focus");
    expect(state.currentCycleIndex).toBe(1);
    expect(state.nextFocusCycleIndex).toBe(1);
    expect(state.completedFocusCountInCycle).toBe(0);
    expect(
      computeDailyPomodoroStats([cancelledFocus], cancelledFocus.date).completedFocusSessions,
    ).toBe(0);
    expect(shouldShowFloatingPomodoro(state, sessions, now)).toBe(false);
  });

  it("keeps completed focuses when a later focus in the same cycle is cancelled", () => {
    const focus = {
      ...createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 1),
      status: "completed" as const,
      completedAt: "2026-04-01T09:25:00.000Z",
      endsAt: "2026-04-01T09:25:00.000Z",
    };
    const shortBreak = {
      ...createPomodoroSession("short_break", "2026-04-01T09:25:00.000Z", 1),
      status: "completed" as const,
      completedAt: "2026-04-01T09:30:00.000Z",
      endsAt: "2026-04-01T09:30:00.000Z",
    };
    const cancelledFocus = {
      ...createPomodoroSession("focus", "2026-04-01T09:50:00.000Z", 2),
      status: "cancelled" as const,
      cancelledAt: "2026-04-01T10:05:00.000Z",
    };
    const now = "2026-04-01T10:05:00.000Z";
    const sessions = [focus, shortBreak, cancelledFocus];

    const state = buildPomodoroState(sessions, [], now);

    expect(state.activeSession).toBeNull();
    expect(state.nextSessionKind).toBe("focus");
    expect(state.currentCycleIndex).toBe(2);
    expect(state.nextFocusCycleIndex).toBe(2);
    expect(state.completedFocusCountInCycle).toBe(1);
    expect(shouldShowFloatingPomodoro(state, sessions, now)).toBe(true);
  });

  it("treats an expired running session as finished for cycle reset (stale DB row)", () => {
    const staleRunning = createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 2);
    expect(staleRunning.status).toBe("running");

    const state = buildPomodoroState([staleRunning], [], "2026-04-01T10:00:00.000Z");

    expect(state.activeSession).toBeNull();
    expect(state.currentCycleIndex).toBe(1);
  });

  it("resets during an in-progress break when idle already exceeded before that break", () => {
    const focusDone = {
      ...createPomodoroSession("focus", "2026-04-01T06:00:00.000Z", 2),
      status: "completed" as const,
      completedAt: "2026-04-01T06:25:00.000Z",
      endsAt: "2026-04-01T06:25:00.000Z",
    };
    const liveBreak = createPomodoroSession("short_break", "2026-04-01T08:50:00.000Z", 2);
    const sessions = [focusDone, liveBreak];
    const now = "2026-04-01T08:52:00.000Z";

    const state = buildPomodoroState(sessions, [], now);
    expect(state.activeSession).toBeNull();
    expect(state.currentCycleIndex).toBe(1);
    expect(state.nextSessionKind).toBe("focus");

    expect(getPomodoroRunningBreakSessionIdsToAutoCompleteWhenReset(sessions, now)).toEqual([
      liveBreak.id,
    ]);
  });

  it("tracks a free-form title inside a running focus session", () => {
    const session = createPomodoroSession("focus", "2026-04-01T11:00:00.000Z", 1);
    const segment = createPomodoroSegment(
      session.id,
      "2026-04-01T11:00:00.000Z",
      null,
      "Inbox zero",
    );

    const details = buildPomodoroSessionDetails([session], [segment]);

    expect(details[0].activeTaskId).toBeNull();
    expect(details[0].activeLabel).toBe("Inbox zero");
  });

  it("builds real-time task summaries from pomodoro segments", () => {
    const session = {
      ...createPomodoroSession("focus", "2026-04-01T11:00:00.000Z", 1),
      status: "completed" as const,
      completedAt: "2026-04-01T11:25:00.000Z",
      endsAt: "2026-04-01T11:25:00.000Z",
    };
    const tasks: Task[] = [
      {
        id: "task-1",
        title: "Project Dash",
        notes: "",
        status: "active",
        bucket: "next_action",
        contextIds: [],
        projectId: null,
        parentTaskId: null,
        scheduledFor: null,
        deadline: null,
        recurringTemplateId: null,
        recurrenceDueDate: null,
        isRecurringInstance: false,
        completedAt: null,
        recurrenceGroupId: null,
        pendingPastRecurrences: 0,
        plannedOrder: null,
        source: "manual",
        sourceExternalId: null,
        sourceUrl: null,
        createdAt: "2026-04-01T10:00:00.000Z",
        updatedAt: "2026-04-01T10:00:00.000Z",
      },
    ];

    const segments = [
      {
        ...createPomodoroSegment(session.id, "2026-04-01T11:00:00.000Z", "task-1"),
        endedAt: "2026-04-01T11:15:00.000Z",
      },
      {
        ...createPomodoroSegment(session.id, "2026-04-01T11:15:00.000Z", null, "Inbox zero"),
        endedAt: "2026-04-01T11:25:00.000Z",
      },
    ];

    const summaries = buildPomodoroTaskSummaries(
      [session],
      segments,
      tasks,
      "2026-04-01",
      "2026-04-01T12:00:00.000Z",
    );

    expect(summaries).toEqual([
      expect.objectContaining({
        taskId: "task-1",
        totalSeconds: 900,
      }),
      expect.objectContaining({
        taskId: null,
        taskTitle: "Inbox zero",
        totalSeconds: 600,
      }),
    ]);
    expect(computeDailyPomodoroStats([session], "2026-04-01").completedFocusSessions).toBe(1);
  });

  it("shows the floating overlay during a live session and after recent completion", () => {
    const running = createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 1);
    const completedFocus = {
      ...createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 1),
      status: "completed" as const,
      completedAt: "2026-04-01T09:25:00.000Z",
      endsAt: "2026-04-01T09:25:00.000Z",
    };

    expect(
      shouldShowFloatingPomodoro(
        buildPomodoroState([running], [], "2026-04-01T09:10:00.000Z"),
        [running],
        "2026-04-01T09:10:00.000Z",
      ),
    ).toBe(true);

    expect(
      shouldShowFloatingPomodoro(
        buildPomodoroState([completedFocus], [], "2026-04-01T09:26:00.000Z"),
        [completedFocus],
        "2026-04-01T09:26:00.000Z",
      ),
    ).toBe(true);
  });

  it("hides the floating overlay on cold start and after idle reset", () => {
    const completedFocus = {
      ...createPomodoroSession("focus", "2026-04-01T09:00:00.000Z", 2),
      status: "completed" as const,
      completedAt: "2026-04-01T09:25:00.000Z",
      endsAt: "2026-04-01T09:25:00.000Z",
    };
    const idleState = buildPomodoroState([], [], "2026-04-01T10:00:00.000Z");
    const resetState = buildPomodoroState([completedFocus], [], "2026-04-01T09:51:00.000Z");

    expect(shouldShowFloatingPomodoro(idleState, [], "2026-04-01T10:00:00.000Z")).toBe(false);
    expect(
      shouldShowFloatingPomodoro(resetState, [completedFocus], "2026-04-01T09:51:00.000Z"),
    ).toBe(false);
  });

  it("counts a completed segment that ended after the provided now", () => {
    const session = {
      ...createPomodoroSession("focus", "2026-04-01T14:00:00.000Z", 1),
      status: "completed" as const,
      completedAt: "2026-04-01T14:25:00.000Z",
      endsAt: "2026-04-01T14:25:00.000Z",
    };
    const tasks: Task[] = [
      {
        id: "task-1",
        title: "Project Dash",
        notes: "",
        status: "active",
        bucket: "next_action",
        contextIds: [],
        projectId: null,
        parentTaskId: null,
        scheduledFor: null,
        deadline: null,
        recurringTemplateId: null,
        recurrenceDueDate: null,
        isRecurringInstance: false,
        completedAt: null,
        recurrenceGroupId: null,
        pendingPastRecurrences: 0,
        plannedOrder: null,
        source: "manual",
        sourceExternalId: null,
        sourceUrl: null,
        createdAt: "2026-04-01T10:00:00.000Z",
        updatedAt: "2026-04-01T10:00:00.000Z",
      },
    ];
    const segments = [
      {
        ...createPomodoroSegment(session.id, "2026-04-01T14:00:00.000Z", "task-1"),
        endedAt: "2026-04-01T14:25:00.000Z",
      },
    ];

    const summaries = buildPomodoroTaskSummaries(
      [session],
      segments,
      tasks,
      "2026-04-01",
      "2026-04-01T12:00:00.000Z",
    );

    expect(summaries).toEqual([
      expect.objectContaining({
        taskId: "task-1",
        totalSeconds: 1500,
      }),
    ]);
  });
});

describe("setPomodoroMinutes", () => {
  afterEach(() => setPomodoroMinutes(undefined));

  it("times new sessions with the chosen length and ignores values out of range", () => {
    setPomodoroMinutes({ focus: 50, short_break: 0 });

    expect(getPomodoroDurationMs("focus")).toBe(50 * 60 * 1000);
    expect(getPomodoroDurationMs("short_break")).toBe(5 * 60 * 1000);
    expect(createPomodoroSession("focus", "2027-01-04T09:00:00.000Z", 1).endsAt).toBe(
      "2027-01-04T09:50:00.000Z",
    );
  });
});
