/**
 * The allocation engine. Pure and deterministic: no clock, no randomness, no I/O.
 *
 * Each 5-minute slot is decided on its own with a strict priority (correction > rule > leisure >
 * confirmed history > heuristics), then neighbours (±30 min) and the optional LLM fill what has no
 * evidence of its own, and `blocks.ts` turns the slots into blocks.
 */
import { addDays } from "../../lib/date";
import { assembleProposal } from "./blocks";
import {
  buildHeuristicIndex,
  type Candidate,
  type HeuristicIndex,
  keywordHits,
  matchNameToProject,
  matchProjectPhrase,
  pomodoroCandidate,
  signalText,
} from "./heuristics";
import { buildHistoryIndex, type HistoryIndex, lookupHistory } from "./history";
import { leisureLabel } from "./leisure";
import { compareRules, ruleMatches } from "./rules";
import {
  extractSignals,
  historyKeys,
  isPrivateChannelKey,
  PRIVATE_CONVERSATION_DETAIL,
  type RowSignals,
} from "./signals";
import { ACTIVE_SLOT_SECONDS, buildDaySlots, SLOT_MS, type Slot } from "./slots";
import { groupKey } from "./targets";
import type {
  ActivityRow,
  AllocationConfidence,
  AllocationDayInput,
  AllocationMode,
  AllocationOptions,
  AllocationTarget,
  AllocationTask,
  DayProposal,
  GitCommit,
  IgnoredReason,
  TimeAllocationRule,
} from "./types";

const NEIGHBOUR_SLOTS = 6;
const COMMIT_BEFORE_MS = 30 * 60_000;
const COMMIT_AFTER_MS = 15 * 60_000;

export interface SlotRowInfo {
  row: ActivityRow;
  signals: RowSignals;
  leisure: string | null;
  rule: TimeAllocationRule | null;
}

export type SlotState = "confirmed" | "idle" | "ignored" | "assigned" | "unassigned";

export interface SlotDecision {
  slot: Slot;
  rows: SlotRowInfo[];
  state: SlotState;
  /** The chosen allocation when assigned, else the suggestion. */
  candidate: Candidate | null;
  ignored: { reason: IgnoredReason; detail: string; storedDetail?: string } | null;
  /** Decided from the slot's own evidence, so neighbours may learn from it. */
  own: boolean;
  /** Commits that supported the candidate. */
  commits: GitCommit[];
}

interface Context {
  input: AllocationDayInput;
  options: AllocationOptions;
  mode: AllocationMode;
  rules: TimeAllocationRule[];
  history: HistoryIndex;
  heuristics: HeuristicIndex;
  tasks: Map<string, AllocationTask>;
}

const RANK: Record<AllocationConfidence, number> = { low: 0, medium: 1, high: 2 };

export const allocationMode = (date: string, today: string, recentDays: number): AllocationMode =>
  date < addDays(today, -recentDays) ? "past" : "recent";

const buildContext = (input: AllocationDayInput, options: AllocationOptions): Context => {
  const projects = new Set(input.projects.map((project) => project.id));
  const tasks = new Map(input.tasks.map((task) => [task.id, task]));
  const isKnownTarget = (target: AllocationTarget) =>
    target.projectId ? projects.has(target.projectId) : tasks.has(target.taskId ?? "");
  return {
    input,
    options,
    mode: allocationMode(input.date, input.today, input.recentDays),
    rules: input.rules
      .filter(
        (rule) =>
          rule.enabled &&
          (rule.action === "ignore" ||
            isKnownTarget({ projectId: rule.projectId, taskId: rule.taskId })),
      )
      .sort(compareRules),
    history: buildHistoryIndex(input.history, input.date, isKnownTarget),
    heuristics: buildHeuristicIndex(input.projects, input.tasks, input.dayTaskIds),
    tasks,
  };
};

const sumSeconds = (rows: readonly SlotRowInfo[]): number =>
  rows.reduce((sum, info) => sum + info.row.seconds, 0);

interface Tally {
  candidate: Candidate;
  group: string;
  seconds: number;
  order: number;
}

/** "No task" is not a disagreement; two different tasks leave the project only, for good. */
const mergeTasks = (a: Candidate, b: Candidate): { taskId: string | null; conflict: boolean } => {
  const previous = a.target?.taskId ?? null;
  const next = b.target?.taskId ?? null;
  const conflict =
    !!a.taskConflict ||
    !!b.taskConflict ||
    (previous !== null && next !== null && previous !== next);
  return { taskId: conflict ? null : (previous ?? next), conflict };
};

/** Adds one piece of evidence; the strongest evidence of a group keeps its reason. */
const addTally = (
  tallies: Map<string, Tally>,
  candidate: Candidate,
  seconds: number,
  order: number,
) => {
  const group = groupKey(candidate.target);
  const existing = tallies.get(group);
  if (!existing) {
    tallies.set(group, { candidate, group, seconds, order });
    return;
  }
  const stronger =
    RANK[candidate.confidence] > RANK[existing.candidate.confidence] ||
    (candidate.confidence === existing.candidate.confidence && order < existing.order);
  const { taskId, conflict } = mergeTasks(existing.candidate, candidate);
  const winner = stronger ? candidate : existing.candidate;
  const projectId = winner.target?.projectId ?? null;
  tallies.set(group, {
    candidate: {
      ...winner,
      target: winner.target
        ? { projectId, taskId: projectId ? taskId : winner.target.taskId }
        : null,
      taskConflict: conflict,
    },
    group,
    seconds: existing.seconds + seconds,
    order: Math.min(order, existing.order),
  });
};

/** A title or private conversation pattern is shown in the preview but never copied to an entry. */
const ruleDetail = (rule: TimeAllocationRule, signals: RowSignals) => ({
  detail: `${rule.field}: ${rule.pattern}`,
  storedDetail:
    rule.field === "title"
      ? rule.field
      : rule.field === "channel" && signals.isPrivateConversation
        ? PRIVATE_CONVERSATION_DETAIL
        : undefined,
});

const ruleCandidate = (rule: TimeAllocationRule, signals: RowSignals): Candidate => ({
  target: rule.action === "ignore" ? null : { projectId: rule.projectId, taskId: rule.taskId },
  reason: "rule",
  ...ruleDetail(rule, signals),
  confidence: "high",
});

const bestByTime = (tallies: Map<string, Tally>): Tally | null =>
  [...tallies.values()].sort(
    (a, b) => b.seconds - a.seconds || a.group.localeCompare(b.group),
  )[0] ?? null;

const historyCandidate = (
  context: Context,
  rows: readonly SlotRowInfo[],
  threshold: number,
): Candidate | null => {
  const scores = new Map<string, Tally>();
  let informed = 0;
  for (const info of rows) {
    const hit = lookupHistory(context.history, info.signals);
    if (!hit) continue;
    informed += info.row.seconds;
    addTally(
      scores,
      {
        target: hit.target,
        reason: "history",
        detail: isPrivateChannelKey(hit.key)
          ? PRIVATE_CONVERSATION_DETAIL
          : hit.key.replace(":", " "),
        confidence: hit.confidence,
      },
      info.row.seconds * hit.share,
      0,
    );
  }
  if (informed < threshold) return null;
  const best = bestByTime(scores);
  if (!best) return null;
  return best.seconds / informed < 0.6 ? { ...best.candidate, confidence: "low" } : best.candidate;
};

const commitCandidate = (
  context: Context,
  slotStartMs: number,
): { candidate: Candidate; commits: GitCommit[] } | null => {
  const nearby = context.input.commits
    .map((commit) => ({ commit, at: Date.parse(commit.authoredAt) }))
    .filter(({ at }) => at >= slotStartMs - COMMIT_BEFORE_MS && at <= slotStartMs + COMMIT_AFTER_MS)
    .sort(
      (a, b) =>
        Math.abs(a.at - slotStartMs) - Math.abs(b.at - slotStartMs) ||
        a.commit.repo.localeCompare(b.commit.repo) ||
        a.commit.subject.localeCompare(b.commit.subject),
    );
  const groups = new Map<
    string,
    { candidate: Candidate; commits: GitCommit[]; distance: number }
  >();
  for (const { commit, at } of nearby) {
    const candidate = resolveCommit(context, commit);
    if (!candidate) continue;
    const group = groupKey(candidate.target);
    const entry = groups.get(group) ?? {
      candidate,
      commits: [],
      distance: Math.abs(at - slotStartMs),
    };
    entry.commits.push(commit);
    const { taskId, conflict } = mergeTasks(entry.candidate, candidate);
    const { target } = entry.candidate;
    if (target?.projectId) {
      entry.candidate = {
        ...entry.candidate,
        target: { projectId: target.projectId, taskId },
        taskConflict: conflict,
      };
    }
    groups.set(group, entry);
  }
  const best = [...groups.entries()].sort(
    (a, b) =>
      b[1].commits.length - a[1].commits.length ||
      a[1].distance - b[1].distance ||
      a[0].localeCompare(b[0]),
  )[0];
  return best ? { candidate: best[1].candidate, commits: best[1].commits } : null;
};

/** Which project a commit's repository belongs to: rule, history, name, then subject words. */
const resolveCommit = (context: Context, commit: GitCommit): Candidate | null => {
  const signals: RowSignals = {
    app: null,
    domain: null,
    title: null,
    channel: null,
    isDirectMessage: false,
    isPrivateConversation: false,
    repo: commit.repo.toLowerCase(),
    repoSlug: commit.slug?.toLowerCase() ?? null,
    file: null,
    meeting: false,
    genericTool: false,
  };
  const detail = commit.slug ?? commit.repo;
  const rule = context.rules.find((item) => item.field === "repo" && ruleMatches(item, signals));
  if (rule) {
    return rule.action === "assign"
      ? { ...ruleCandidate(rule, signals), reason: "commit", detail, storedDetail: undefined }
      : null;
  }
  const hit = lookupHistory(context.history, signals);
  if (hit?.target) {
    const confidence = hit.confidence === "low" ? "low" : "medium";
    return { target: hit.target, reason: "commit", detail, confidence };
  }
  const named = matchNameToProject(context.heuristics, commit.repo);
  if (named) return { target: named.target, reason: "commit", detail, confidence: "medium" };
  const phrase = matchProjectPhrase(context.heuristics, commit.subject);
  if (phrase) return { target: phrase.target, reason: "commit", detail, confidence: "medium" };
  // Word order must not choose: two projects say nothing, two tasks leave the project only.
  const hits = keywordHits(context.heuristics, commit.subject);
  if (new Set(hits.map((hit) => groupKey(hit.target))).size !== 1) return null;
  const taskIds = new Set(hits.flatMap((hit) => (hit.target.taskId ? [hit.target.taskId] : [])));
  return {
    target: { ...hits[0].target, taskId: taskIds.size === 1 ? [...taskIds][0] : null },
    taskConflict: taskIds.size > 1,
    reason: "commit",
    detail,
    confidence: "low",
  };
};

const heuristicCandidate = (
  context: Context,
  slot: Slot,
  rows: readonly SlotRowInfo[],
  threshold: number,
): { candidate: Candidate; commits: GitCommit[] } | null => {
  // Order breaks ties between equal confidences: Pomodoro, repository, commit, name, keyword.
  const tallies = new Map<string, Tally>();
  const keywords = new Map<
    string,
    { target: AllocationTarget; taskIds: Set<string>; words: Set<string>; seconds: number }
  >();

  for (const info of rows) {
    const { signals } = info;
    const seconds = info.row.seconds;
    if (signals.repo) {
      const match = matchNameToProject(context.heuristics, signals.repo);
      if (match) {
        addTally(
          tallies,
          {
            target: match.target,
            reason: "heuristic",
            detail: signals.isPrivateConversation
              ? PRIVATE_CONVERSATION_DETAIL
              : `repo ${signals.repoSlug ?? signals.repo}`,
            confidence: match.confidence,
          },
          seconds,
          1,
        );
      }
    }
    if (signals.channel && !signals.isDirectMessage) {
      const match = matchNameToProject(context.heuristics, signals.channel);
      if (match) {
        addTally(
          tallies,
          {
            target: match.target,
            reason: "heuristic",
            detail: signals.isPrivateConversation
              ? PRIVATE_CONVERSATION_DETAIL
              : `channel ${signals.channel}`,
            confidence: "medium",
          },
          seconds,
          3,
        );
      }
    }
    const text = signalText(signals);
    const phrase = matchProjectPhrase(context.heuristics, text);
    if (phrase) {
      addTally(
        tallies,
        { target: phrase.target, reason: "heuristic", detail: phrase.title, confidence: "medium" },
        seconds,
        3,
      );
    }
    const counted = new Set<string>();
    for (const hit of keywordHits(context.heuristics, text)) {
      const group = groupKey(hit.target);
      const entry = keywords.get(group) ?? {
        target: hit.target,
        taskIds: new Set<string>(),
        words: new Set<string>(),
        seconds: 0,
      };
      if (hit.target.taskId) entry.taskIds.add(hit.target.taskId);
      entry.words.add(hit.keyword);
      if (!counted.has(group)) entry.seconds += seconds;
      counted.add(group);
      keywords.set(group, entry);
    }
  }

  for (const entry of keywords.values()) {
    addTally(
      tallies,
      {
        target: {
          ...entry.target,
          taskId: entry.taskIds.size === 1 ? [...entry.taskIds][0] : null,
        },
        taskConflict: entry.taskIds.size > 1,
        reason: "heuristic",
        detail: [...entry.words].sort().join(", "),
        // The words were read in window titles: only the preview shows them.
        storedDetail: "mots-clés",
        confidence: entry.words.size >= 2 ? "medium" : "low",
      },
      entry.seconds,
      4,
    );
  }

  const pomodoro = pomodoroCandidate(slot.startMs, SLOT_MS, context.input.pomodoro, context.tasks);
  if (pomodoro) addTally(tallies, pomodoro, slot.seconds, 0);

  // Commits only speak when the screen shows a tool that could be working on anything.
  const generic = sumSeconds(rows.filter((info) => info.signals.genericTool));
  const commit =
    generic > 0 && generic >= sumSeconds(rows) / 2 ? commitCandidate(context, slot.startMs) : null;
  if (commit) addTally(tallies, commit.candidate, generic, 2);

  const best = [...tallies.values()]
    .filter((tally) => tally.seconds >= threshold)
    .sort(
      (a, b) =>
        RANK[b.candidate.confidence] - RANK[a.candidate.confidence] ||
        a.order - b.order ||
        b.seconds - a.seconds ||
        a.group.localeCompare(b.group),
    )[0];
  if (!best) return null;
  return {
    candidate: best.candidate,
    commits: commit && groupKey(commit.candidate.target) === best.group ? commit.commits : [],
  };
};

const accepts = (mode: AllocationMode, candidate: Candidate): boolean =>
  mode === "past" || candidate.confidence !== "low";

const decideOwn = (context: Context, decision: SlotDecision): void => {
  const { slot, rows } = decision;
  const threshold = Math.min(ACTIVE_SLOT_SECONDS, slot.seconds / 2);

  const ruled = rows.filter((info) => info.rule?.action === "assign");
  const ruleIgnored = rows.filter((info) => info.rule?.action === "ignore");
  const leisure = rows.filter((info) => !info.rule && info.leisure !== null);
  const work = rows.filter((info) => !info.rule && info.leisure === null);

  const ignoredSeconds = sumSeconds(ruleIgnored) + sumSeconds(leisure);
  if (ignoredSeconds > slot.seconds / 2) {
    const byRule = sumSeconds(ruleIgnored) >= sumSeconds(leisure);
    const top = (byRule ? ruleIgnored : leisure)
      .slice()
      .sort((a, b) => b.row.seconds - a.row.seconds)[0];
    decision.state = "ignored";
    decision.ignored = byRule
      ? { reason: "rule", ...ruleDetail(top.rule as TimeAllocationRule, top.signals) }
      : { reason: "leisure", detail: top.leisure ?? "" };
    return;
  }

  const ruleTallies = new Map<string, Tally>();
  for (const info of ruled) {
    const found = ruleCandidate(info.rule as TimeAllocationRule, info.signals);
    addTally(ruleTallies, found, info.row.seconds, 0);
  }
  const byRule = bestByTime(ruleTallies);
  let candidate: Candidate | null =
    byRule && sumSeconds(ruled) >= threshold ? byRule.candidate : null;

  if (!candidate) candidate = historyCandidate(context, work, threshold);
  if (!candidate) {
    const heuristic = heuristicCandidate(context, slot, work, threshold);
    if (heuristic) {
      candidate = heuristic.candidate;
      decision.commits = heuristic.commits;
    }
  }
  if (!candidate) return;

  decision.candidate = candidate;
  decision.own = true;
  if (!accepts(context.mode, candidate)) return;
  if (candidate.target) {
    decision.state = "assigned";
  } else {
    decision.state = "ignored";
    decision.ignored = { reason: "history", detail: candidate.detail };
  }
};

const propagate = (
  context: Context,
  decisions: SlotDecision[],
  confirmedTargets: ReadonlyMap<number, AllocationTarget>,
): void => {
  decisions.forEach((decision, index) => {
    if (decision.state !== "unassigned" || decision.own) return;
    const scores = new Map<
      string,
      {
        target: AllocationTarget;
        weight: number;
        before: boolean;
        after: boolean;
        /** Rank of the most confident slot voting for the group; confirmed counts as high. */
        strongest: number;
      }
    >();
    let total = 0;
    for (let distance = 1; distance <= NEIGHBOUR_SLOTS; distance += 1) {
      for (const direction of [-1, 1]) {
        const at = index + direction * distance;
        const other = decisions[at];
        if (!other) continue;
        const confirmed = confirmedTargets.get(at);
        const target = confirmed ?? (other.own ? other.candidate?.target : null);
        if (!target) continue;
        const source: AllocationConfidence = confirmed
          ? "high"
          : (other.candidate?.confidence ?? "low");
        const certainty = source === "low" ? 0.5 : 1;
        const weight = ((NEIGHBOUR_SLOTS + 1 - distance) / NEIGHBOUR_SLOTS) * certainty;
        const group = groupKey(target);
        const score = scores.get(group) ?? {
          target: { ...target, taskId: target.projectId ? null : target.taskId },
          weight: 0,
          before: false,
          after: false,
          strongest: RANK.low,
        };
        score.weight += weight;
        score.strongest = Math.max(score.strongest, RANK[source]);
        if (direction < 0) score.before = true;
        else score.after = true;
        scores.set(group, score);
        total += weight;
      }
    }
    const best = [...scores.entries()].sort(
      (a, b) => b[1].weight - a[1].weight || a[0].localeCompare(b[0]),
    )[0]?.[1];
    if (!best) return;
    const surrounded = best.before && best.after && best.weight / total >= 0.6 && best.weight >= 1;
    const candidate: Candidate = {
      target: best.target,
      reason: "neighbour",
      detail: "",
      // Never more confident than the strongest slot it was inferred from.
      confidence: surrounded && best.strongest >= RANK.medium ? "medium" : "low",
    };
    decision.candidate = candidate;
    if (accepts(context.mode, candidate)) decision.state = "assigned";
  });
};

const applyAiSuggestions = (context: Context, decisions: SlotDecision[]): void => {
  const suggestions = context.options.aiSuggestions;
  if (!suggestions) return;
  const projects = new Set(context.input.projects.map((project) => project.id));
  for (const decision of decisions) {
    if (decision.state !== "unassigned" && decision.state !== "assigned") continue;
    if (decision.own) continue;
    const current = decision.candidate;
    if (current && !(current.reason === "neighbour" && current.confidence === "low")) continue;
    const suggestion = suggestions[new Date(decision.slot.startMs).toISOString()];
    if (!suggestion) continue;
    if (suggestion.ignore) {
      // The model never hides time by itself: the user decides.
      decision.candidate = { target: null, reason: "ai", detail: "", confidence: "low" };
      decision.state = "unassigned";
      continue;
    }
    if (!suggestion.projectId || !projects.has(suggestion.projectId)) continue;
    decision.candidate = {
      target: { projectId: suggestion.projectId, taskId: null },
      reason: "ai",
      detail: "",
      confidence: "low",
    };
    decision.state = context.mode === "past" ? "assigned" : "unassigned";
  }
};

export const decideSlots = (
  input: AllocationDayInput,
  options: AllocationOptions = {},
): { mode: AllocationMode; decisions: SlotDecision[] } => {
  const context = buildContext(input, options);
  const confirmedTargets = new Map<number, AllocationTarget>();

  const decisions = buildDaySlots(input.rows, input.date, input.timeZone).map((slot, index) => {
    const rows: SlotRowInfo[] = slot.rows.map((row) => {
      const signals = extractSignals(row);
      return {
        row,
        signals,
        leisure: leisureLabel(row, signals),
        rule: context.rules.find((rule) => ruleMatches(rule, signals)) ?? null,
      };
    });
    const decision: SlotDecision = {
      slot,
      rows,
      state: slot.seconds >= ACTIVE_SLOT_SECONDS ? "unassigned" : "idle",
      candidate: null,
      ignored: null,
      own: false,
      commits: [],
    };

    const startAt = new Date(slot.startMs).toISOString();
    const endAt = new Date(slot.startMs + SLOT_MS).toISOString();
    const confirmed = input.entries.find((entry) => entry.startAt < endAt && startAt < entry.endAt);
    if (confirmed) {
      decision.state = "confirmed";
      if (confirmed.kind === "work") {
        confirmedTargets.set(index, {
          projectId: confirmed.projectId,
          taskId: confirmed.taskId,
        });
      }
      return decision;
    }

    const override = options.overrides?.[startAt];
    if (override) {
      const target =
        override.kind === "assign"
          ? { projectId: override.projectId, taskId: override.taskId }
          : null;
      decision.candidate = { target, reason: "manual", detail: "", confidence: "high" };
      decision.own = true;
      decision.state = target ? "assigned" : "ignored";
      decision.ignored = target ? null : { reason: "manual", detail: "" };
      return decision;
    }

    if (decision.state === "unassigned") decideOwn(context, decision);
    return decision;
  });

  propagate(context, decisions, confirmedTargets);
  applyAiSuggestions(context, decisions);
  return { mode: context.mode, decisions };
};

/** Signal keys of the rows that justify a slot's allocation. */
export const slotSignals = (decision: SlotDecision): Record<string, number> => {
  const signals: Record<string, number> = {};
  const work = decision.rows.filter(
    (info) => info.rule?.action === "assign" || (!info.rule && info.leisure === null),
  );
  const rows = decision.state === "assigned" && work.length > 0 ? work : decision.rows;
  for (const info of rows) {
    for (const key of historyKeys(info.signals)) {
      signals[key] = (signals[key] ?? 0) + info.row.seconds;
    }
  }
  if (decision.candidate?.reason === "commit") {
    for (const commit of decision.commits) {
      signals[`repo:${commit.repo.toLowerCase()}`] = decision.slot.seconds;
    }
  }
  return signals;
};

export const buildDayProposal = (
  input: AllocationDayInput,
  options: AllocationOptions = {},
): DayProposal => {
  const { mode, decisions } = decideSlots(input, options);
  return assembleProposal(input, mode, decisions);
};
