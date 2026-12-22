/** From per-slot decisions to blocks, review items, ignored runs, totals and reconciliation. */
import type { SlotDecision } from "./engine";
import { slotSignals } from "./engine";
import { EVIDENCE_ITEM_LIMIT } from "./entries";
import { SLOT_MS, SLOT_SECONDS } from "./slots";
import { groupKey } from "./targets";
import type {
  AllocationConfidence,
  AllocationDayInput,
  AllocationMode,
  AllocationReason,
  DayProposal,
  IgnoredRun,
  ProjectTotal,
  ProposedBlock,
  Reconciliation,
  ReviewItem,
  ScreenItem,
  TimeEntryEvidence,
} from "./types";

/** Holes of at most 10 minutes between two blocks of the same project are filled. */
const MAX_HOLE_SLOTS = 2;
/** A block shorter than 10 minutes needs high-confidence evidence to stay. */
const MIN_BLOCK_SLOTS = 2;
const SCREEN_LIMIT = 6;
const SIGNAL_LIMIT = 15;

const REASON_RANK: Record<AllocationReason, number> = {
  manual: 0,
  rule: 1,
  pomodoro: 2,
  history: 3,
  commit: 4,
  heuristic: 5,
  neighbour: 6,
  ai: 7,
};

interface Run {
  group: string;
  start: number;
  /** Exclusive. */
  end: number;
}

const chosenTask = (decision: SlotDecision): string | null =>
  decision.candidate?.reason === "manual" ? (decision.candidate.target?.taskId ?? null) : null;

/**
 * Slots of one project normally merge, and the block keeps no task when they disagree. A task the
 * user picked is never merged away: slots naming another task stay in their own block.
 */
const keepsChosenTasks = (slots: readonly SlotDecision[]): boolean => {
  const chosen = new Set(slots.map(chosenTask).filter((id): id is string => id !== null));
  if (chosen.size === 0) return true;
  const [task] = chosen;
  return (
    chosen.size === 1 &&
    slots.every(
      (decision) =>
        !decision.candidate?.taskConflict && (decision.candidate?.target?.taskId ?? task) === task,
    )
  );
};

const directSlots = (run: Run, decisions: readonly SlotDecision[]): SlotDecision[] =>
  decisions.slice(run.start, run.end).filter((decision) => isDirect(decision, run.group));

const assignedRuns = (decisions: readonly SlotDecision[]): Run[] => {
  const runs: Run[] = [];
  decisions.forEach((decision, index) => {
    if (decision.state !== "assigned") return;
    const group = groupKey(decision.candidate?.target ?? null);
    const last = runs[runs.length - 1];
    if (
      last &&
      last.end === index &&
      last.group === group &&
      keepsChosenTasks([...directSlots(last, decisions), decision])
    ) {
      last.end = index + 1;
    } else runs.push({ group, start: index, end: index + 1 });
  });
  return runs;
};

/** A hole may only cover idle time or unclaimed time that does not point somewhere else. */
const fillable = (decision: SlotDecision, group: string): boolean =>
  decision.state === "idle" ||
  (decision.state === "unassigned" &&
    (!decision.candidate || groupKey(decision.candidate.target) === group));

const fillHoles = (runs: readonly Run[], decisions: readonly SlotDecision[]): Run[] => {
  const merged: Run[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.group === run.group &&
      run.start - last.end <= MAX_HOLE_SLOTS &&
      decisions.slice(last.end, run.start).every((decision) => fillable(decision, run.group)) &&
      keepsChosenTasks([...directSlots(last, decisions), ...directSlots(run, decisions)])
    ) {
      last.end = run.end;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
};

const isDirect = (decision: SlotDecision, group: string): boolean =>
  decision.state === "assigned" && groupKey(decision.candidate?.target ?? null) === group;

const top = (totals: Map<string, number>): string[] =>
  [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, EVIDENCE_ITEM_LIMIT)
    .map(([value]) => value);

const describeSlots = (decisions: readonly SlotDecision[]) => {
  const lists = {
    apps: new Map<string, number>(),
    domains: new Map<string, number>(),
    titles: new Map<string, number>(),
    channels: new Map<string, number>(),
    repos: new Map<string, number>(),
    files: new Map<string, number>(),
  };
  const screen = new Map<string, ScreenItem>();
  const signals = new Map<string, number>();
  const commits = new Set<string>();
  const add = (map: Map<string, number>, value: string | null, seconds: number) => {
    if (value) map.set(value, (map.get(value) ?? 0) + seconds);
  };

  for (const decision of decisions) {
    for (const { row, signals: found } of decision.rows) {
      add(lists.apps, found.app, row.seconds);
      add(lists.domains, found.domain, row.seconds);
      add(lists.titles, found.title, row.seconds);
      add(lists.channels, found.channel, row.seconds);
      add(lists.repos, found.repoSlug ?? found.repo, row.seconds);
      add(lists.files, found.file, row.seconds);
      const key = JSON.stringify([found.app, found.domain, found.title]);
      const item = screen.get(key) ?? {
        app: found.app,
        domain: found.domain,
        title: found.title,
        channel: found.channel,
        isDirectMessage: found.isDirectMessage,
        isPrivateConversation: found.isPrivateConversation,
        repo: found.repoSlug ?? found.repo,
        file: found.file,
        seconds: 0,
      };
      item.seconds += row.seconds;
      screen.set(key, item);
    }
    for (const [key, seconds] of Object.entries(slotSignals(decision))) {
      signals.set(key, (signals.get(key) ?? 0) + seconds);
    }
    for (const commit of decision.commits) {
      commits.add(`${commit.slug ?? commit.repo}: ${commit.subject}`);
    }
  }

  const evidence: TimeEntryEvidence = {
    apps: top(lists.apps),
    domains: top(lists.domains),
    titles: top(lists.titles),
    channels: top(lists.channels),
    repos: top(lists.repos),
    files: top(lists.files),
    commits: [...commits].sort().slice(0, EVIDENCE_ITEM_LIMIT),
  };
  return {
    evidence,
    signals: Object.fromEntries(
      [...signals.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, SIGNAL_LIMIT),
    ),
    onScreen: [...screen.values()]
      .sort((a, b) => b.seconds - a.seconds || (a.title ?? "").localeCompare(b.title ?? ""))
      .slice(0, SCREEN_LIMIT),
  };
};

const span = (all: readonly SlotDecision[], direct: readonly SlotDecision[]) => {
  const slotStarts = all.map((decision) => new Date(decision.slot.startMs).toISOString());
  return {
    id: slotStarts[0],
    startAt: slotStarts[0],
    endAt: new Date(all[all.length - 1].slot.startMs + SLOT_MS).toISOString(),
    minutes: (all.length * SLOT_SECONDS) / 60,
    trackedSeconds: all.reduce((sum, decision) => sum + decision.slot.seconds, 0),
    slotStarts,
    ...describeSlots(direct),
  };
};

const mostCommonConfidence = (values: readonly AllocationConfidence[]): AllocationConfidence => {
  const order: AllocationConfidence[] = ["low", "medium", "high"];
  const count = (value: AllocationConfidence) => values.filter((item) => item === value).length;
  // `sort` is stable, so a tie keeps the lower confidence first.
  return order.slice().sort((a, b) => count(b) - count(a))[0];
};

/** The one task the candidates of a project agree on; naming none is not a disagreement. */
const agreedTask = (
  candidates: readonly NonNullable<SlotDecision["candidate"]>[],
): string | null => {
  const taskIds = new Set(
    candidates.flatMap(({ target }) => (target?.taskId ? [target.taskId] : [])),
  );
  return taskIds.size === 1 && !candidates.some((candidate) => candidate.taskConflict)
    ? [...taskIds][0]
    : null;
};

/** The user's pick, else the task agreed on anywhere in the block, filled holes included. */
const blockTask = (
  group: string,
  all: readonly SlotDecision[],
  direct: readonly SlotDecision[],
): string | null => {
  const chosen = direct.map(chosenTask).find((id) => id !== null);
  return (
    chosen ??
    agreedTask(
      all.flatMap(({ candidate }) =>
        candidate?.target && groupKey(candidate.target) === group ? [candidate] : [],
      ),
    )
  );
};

const toBlock = (run: Run, decisions: readonly SlotDecision[]): ProposedBlock => {
  const all = decisions.slice(run.start, run.end);
  const direct = all.filter((decision) => isDirect(decision, run.group));
  const candidates = direct.map(
    (decision) => decision.candidate as NonNullable<SlotDecision["candidate"]>,
  );
  const reasons = new Map<
    string,
    { reason: AllocationReason; detail: string; storedDetail?: string; minutes: number }
  >();
  for (const candidate of candidates) {
    const key = `${candidate.reason}\u0000${candidate.detail}`;
    const entry = reasons.get(key) ?? {
      reason: candidate.reason,
      detail: candidate.detail,
      minutes: 0,
    };
    entry.storedDetail ??= candidate.storedDetail;
    entry.minutes += SLOT_SECONDS / 60;
    reasons.set(key, entry);
  }
  const sorted = [...reasons.values()].sort(
    (a, b) =>
      REASON_RANK[a.reason] - REASON_RANK[b.reason] ||
      b.minutes - a.minutes ||
      a.detail.localeCompare(b.detail),
  );
  const projectId = candidates[0].target?.projectId ?? null;
  return {
    ...span(all, direct),
    projectId,
    taskId: blockTask(run.group, all, direct),
    reason: sorted[0].reason,
    reasonDetail: sorted[0].storedDetail ?? sorted[0].detail,
    confidence: mostCommonConfidence(candidates.map((candidate) => candidate.confidence)),
    certain: all.every(
      (decision) =>
        decision.slot.seconds === 0 ||
        (isDirect(decision, run.group) && decision.candidate?.confidence === "high"),
    ),
    reasons: sorted.map(({ reason, detail, minutes }) => ({ reason, detail, minutes })),
  };
};

/** Consecutive slots that match and share a key. */
const groupSlots = (
  decisions: readonly SlotDecision[],
  keyOf: (decision: SlotDecision) => string | null,
): SlotDecision[][] => {
  const groups: SlotDecision[][] = [];
  let previous: string | null = null;
  for (const decision of decisions) {
    const key = keyOf(decision);
    if (key !== null) {
      if (key === previous) groups[groups.length - 1].push(decision);
      else groups.push([decision]);
    }
    previous = key;
  }
  return groups;
};

const buildTotals = (blocks: readonly ProposedBlock[]): ProjectTotal[] => {
  const totals = new Map<string, ProjectTotal>();
  for (const block of blocks) {
    const key = groupKey(block);
    const total = totals.get(key) ?? {
      key,
      projectId: block.projectId,
      taskId: block.projectId ? null : block.taskId,
      minutes: 0,
      trackedSeconds: 0,
    };
    total.minutes += block.minutes;
    total.trackedSeconds += block.trackedSeconds;
    totals.set(key, total);
  }
  return [...totals.values()].sort((a, b) => b.minutes - a.minutes || a.key.localeCompare(b.key));
};

export const assembleProposal = (
  input: AllocationDayInput,
  mode: AllocationMode,
  decisions: SlotDecision[],
): DayProposal => {
  const runs = fillHoles(assignedRuns(decisions), decisions);
  const kept: Run[] = [];
  for (const run of runs) {
    const direct = decisions.slice(run.start, run.end).filter((item) => isDirect(item, run.group));
    const strong = direct.some((item) => item.candidate?.confidence === "high");
    if (run.end - run.start < MIN_BLOCK_SLOTS && !strong) {
      // Too short to trust: back to "to check", with the same suggestion.
      for (const decision of direct) decision.state = "unassigned";
      continue;
    }
    kept.push(run);
  }

  const blocks = kept.map((run) => toBlock(run, decisions));
  const inBlock = new Set(kept.flatMap((run) => decisions.slice(run.start, run.end)));

  const review: ReviewItem[] = groupSlots(decisions, (decision) =>
    decision.state === "unassigned" && !inBlock.has(decision)
      ? decision.candidate
        ? groupKey(decision.candidate.target)
        : "none"
      : null,
  ).map((slots) => {
    const candidates = slots
      .map((decision) => decision.candidate)
      .filter((item): item is NonNullable<typeof item> => item !== null);
    const candidate =
      candidates.slice().sort((a, b) => REASON_RANK[a.reason] - REASON_RANK[b.reason])[0] ?? null;
    // One click accepts the suggestion for the whole run: it may only name an agreed task.
    const target = candidate?.target?.projectId
      ? { projectId: candidate.target.projectId, taskId: agreedTask(candidates) }
      : (candidate?.target ?? null);
    return {
      ...span(slots, slots),
      suggestion: candidate
        ? {
            target,
            ignore: target === null,
            reason: candidate.reason,
            detail: candidate.detail,
            confidence: candidate.confidence,
          }
        : null,
    };
  });

  const ignored: IgnoredRun[] = groupSlots(decisions, (decision) =>
    decision.state === "ignored" && !inBlock.has(decision)
      ? (decision.ignored?.reason ?? "leisure")
      : null,
  ).map((slots) => {
    const reason = slots[0].ignored?.reason ?? "leisure";
    return {
      ...span(slots, slots),
      reason,
      detail: slots[0].ignored?.detail ?? "",
      storedDetail: slots[0].ignored?.storedDetail,
      explicit: reason === "manual" || reason === "rule",
    };
  });

  const reconciliation: Reconciliation = {
    importedSeconds: 0,
    assignedSeconds: 0,
    reviewSeconds: 0,
    ignoredSeconds: 0,
    confirmedSeconds: 0,
    idleSeconds: 0,
  };
  for (const decision of decisions) {
    const seconds = decision.slot.seconds;
    reconciliation.importedSeconds += seconds;
    if (inBlock.has(decision)) reconciliation.assignedSeconds += seconds;
    else if (decision.state === "ignored") reconciliation.ignoredSeconds += seconds;
    else if (decision.state === "confirmed") reconciliation.confirmedSeconds += seconds;
    else if (decision.state === "idle") reconciliation.idleSeconds += seconds;
    else reconciliation.reviewSeconds += seconds;
  }

  return {
    date: input.date,
    timeZone: input.timeZone,
    mode,
    blocks,
    review,
    ignored,
    totals: buildTotals(blocks),
    reconciliation,
  };
};
