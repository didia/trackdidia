import { useTranslation } from "react-i18next";
import type { AssistantInbox } from "../../app/use-assistant-inbox";
import type { AssistantAction } from "../../domain/assistant/types";
import type { PersistedTextareaHandle } from "../PersistedTextarea";
import { PendingList } from "./PendingList";

/**
 * What the assistant drafted for one step of a review, below your own notes. Accepting here adds the
 * draft after what you wrote, including what is not saved yet: nothing of yours is replaced.
 */
export const ReviewDrafts = ({
  actions,
  inbox,
  field,
}: {
  actions: AssistantAction[];
  inbox: AssistantInbox;
  /** The notes a draft goes to, as they are on screen. */
  field: (action: AssistantAction) => PersistedTextareaHandle | null | undefined;
}) => {
  const { t } = useTranslation("assistant");
  if (actions.length === 0) return null;

  const accept: AssistantInbox["accept"] = async (action, options = {}) => {
    const request = options.request ?? action.request;
    const notes = field(action);
    const typed = notes?.getDraft().trim() ?? "";
    if (request.type !== "draft_note" || !typed || request.text.includes(typed)) {
      return inbox.accept(action, options);
    }
    // Saved first, so that a save still waiting cannot land on top of the draft.
    notes?.flush();
    const text = `${typed}\n\n${request.text.trim()}`;
    const applied = await inbox.accept(action, { ...options, request: { ...request, text } });
    if (applied) notes?.setDraft(text);
    return applied;
  };

  return (
    <>
      {actions.some((action) => action.request.type === "draft_note") ? (
        <p className="empty-copy">{t("draftAppends")}</p>
      ) : null}
      <PendingList actions={actions} inbox={{ ...inbox, accept }} />
    </>
  );
};
