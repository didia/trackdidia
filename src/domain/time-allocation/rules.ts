import { matchesDomain } from "./leisure";
import type { RowSignals } from "./signals";
import type { TimeAllocationRule, TimeAllocationRuleField } from "./types";

export const normalizeText = (value: string): string =>
  value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** When several rules match, the more precise field wins. */
const FIELD_RANK: Record<TimeAllocationRuleField, number> = {
  title: 6,
  file: 5,
  channel: 4,
  repo: 3,
  domain: 2,
  app: 1,
};

export const ruleMatches = (rule: TimeAllocationRule, signals: RowSignals): boolean => {
  const pattern = normalizeText(rule.pattern.trim());
  if (!pattern) return false;
  switch (rule.field) {
    case "app":
      return signals.app !== null && normalizeText(signals.app) === pattern;
    case "domain":
      return (
        signals.domain !== null && matchesDomain(signals.domain, pattern.replace(/^www\./, ""))
      );
    case "title":
      return signals.title !== null && normalizeText(signals.title).includes(pattern);
    case "channel":
      return (
        signals.channel !== null && normalizeText(signals.channel) === pattern.replace(/^#/, "")
      );
    case "repo":
      return (
        (signals.repo !== null && normalizeText(signals.repo) === pattern) ||
        (signals.repoSlug !== null && normalizeText(signals.repoSlug) === pattern)
      );
    case "file":
      return signals.file !== null && normalizeText(signals.file) === pattern;
  }
};

/** Deterministic: field precision, then pattern length, then most recent, then id. */
export const compareRules = (a: TimeAllocationRule, b: TimeAllocationRule): number =>
  FIELD_RANK[b.field] - FIELD_RANK[a.field] ||
  b.pattern.length - a.pattern.length ||
  b.updatedAt.localeCompare(a.updatedAt) ||
  a.id.localeCompare(b.id);
