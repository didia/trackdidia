/** What one client may read and which tool groups it may call. Pure. See docs/assistant.md. */
import type { AssistantPreset } from "./types";

/** Read sections, ticked per client. An unticked one is absent from every answer. */
export const ASSISTANT_SECTIONS = [
  /** Active project and context names. */
  "names",
  /** Tasks, project notes, Pomodoro. */
  "tasks",
  "metrics",
  "principles",
  "recent_notes",
  "journal",
  "reviews",
  "goals",
  "memories",
  "finance_summary",
  "finance_transactions",
] as const;
export type AssistantSection = (typeof ASSISTANT_SECTIONS)[number];

/** Groups of writing tools. Which of them apply at once is the autonomy table's decision. */
export const ASSISTANT_SCOPES = ["capture", "organize", "tasks", "day", "finance"] as const;
export type AssistantScope = (typeof ASSISTANT_SCOPES)[number];

/** Turning one of these on sends something private to the provider behind the client. */
export const SENSITIVE_SECTIONS: readonly AssistantSection[] = [
  "principles",
  "recent_notes",
  "journal",
  "memories",
  "finance_summary",
  "finance_transactions",
];

/** The only sections that exist on a `work` profile. */
const WORK_SECTIONS: readonly AssistantSection[] = ["names", "tasks"];

const DEFAULT_SECTIONS: Record<AssistantPreset, readonly AssistantSection[]> = {
  interactive: ["names", "tasks", "metrics", "reviews", "goals"],
  loop: ASSISTANT_SECTIONS.filter((section) => section !== "journal"),
  capture: ["names"],
  legacy: ["names", "tasks"],
};

const DEFAULT_SCOPES: Record<AssistantPreset, readonly AssistantScope[]> = {
  interactive: ASSISTANT_SCOPES,
  loop: ASSISTANT_SCOPES,
  capture: ["capture"],
  legacy: ["capture", "organize"],
};

export const defaultSections = (preset: AssistantPreset): AssistantSection[] => [
  ...DEFAULT_SECTIONS[preset],
];

export const defaultScopes = (preset: AssistantPreset): AssistantScope[] => [
  ...DEFAULT_SCOPES[preset],
];

/** What you may tick for a kind of client: an email client and the old token stay as they are. */
export const editableSections = (preset: AssistantPreset): readonly AssistantSection[] =>
  preset === "interactive" || preset === "loop" ? ASSISTANT_SECTIONS : [];

/** The only writing tools on a `work` profile: what the bridge could already write there. */
const WORK_SCOPES: readonly AssistantScope[] = ["capture", "organize"];

export const effectiveScopes = (
  client: { preset: AssistantPreset; scopes: readonly string[] },
  profile: "personal" | "work",
): AssistantScope[] =>
  DEFAULT_SCOPES[client.preset].filter(
    (scope) =>
      client.scopes.includes(scope) && (profile === "personal" || WORK_SCOPES.includes(scope)),
  );

export const effectiveSections = (
  client: { preset: AssistantPreset; readSections: readonly string[] },
  profile: "personal" | "work",
): AssistantSection[] => {
  const allowed = editableSections(client.preset);
  const limit = allowed.length > 0 ? allowed : DEFAULT_SECTIONS[client.preset];
  return ASSISTANT_SECTIONS.filter(
    (section) =>
      client.readSections.includes(section) &&
      limit.includes(section) &&
      (profile === "personal" || WORK_SECTIONS.includes(section)),
  );
};
