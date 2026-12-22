import type { AssistantInbox } from "../../app/use-assistant-inbox";
import type { AssistantAction } from "../../domain/assistant/types";
import { PendingList } from "./PendingList";

/** What the assistant drafted for one step of a review, below your own notes. */
export const ReviewDrafts = ({
  actions,
  inbox,
}: {
  actions: AssistantAction[];
  inbox: AssistantInbox;
}) => (actions.length > 0 ? <PendingList actions={actions} inbox={inbox} /> : null);
