import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantInbox } from "../../app/use-assistant-inbox";
import type { AssistantAction } from "../../domain/assistant/types";
import { ProposalCard } from "./ProposalCard";
import { QuestionCard } from "./QuestionCard";

/** Waiting proposals, grouped by kind. "Tout accepter" never crosses a group. */
export const PendingList = ({
  actions,
  inbox,
}: {
  actions: AssistantAction[];
  inbox: AssistantInbox;
}) => {
  const { t } = useTranslation("assistant");
  const groups = new Map<AssistantAction["actionType"], AssistantAction[]>();
  for (const action of actions) {
    groups.set(action.actionType, [...(groups.get(action.actionType) ?? []), action]);
  }

  const accepting = useRef(false);
  const [running, setRunning] = useState(false);
  // Never confirms a "changed since": those stay, with their notice, to be read one by one.
  const acceptAll = async (group: AssistantAction[]) => {
    if (accepting.current) return;
    accepting.current = true;
    setRunning(true);
    try {
      for (const action of group) await inbox.accept(action);
    } finally {
      accepting.current = false;
      setRunning(false);
    }
  };

  return (
    <>
      {[...groups.entries()].map(([actionType, group]) => (
        <section key={actionType} aria-label={t(`actionType.${actionType}`)}>
          <header className="assistant-group__header">
            <h3>
              {t(`actionType.${actionType}`)} ({group.length})
            </h3>
            {group.length > 1 && actionType !== "ask_question" ? (
              <button
                className="button"
                type="button"
                disabled={running}
                onClick={() => void acceptAll(group)}
              >
                {t("acceptAll")}
              </button>
            ) : null}
          </header>
          {group.map((action) =>
            action.request.type === "ask_question" ? (
              <QuestionCard key={action.id} action={action} inbox={inbox} />
            ) : (
              <ProposalCard key={action.id} action={action} inbox={inbox} />
            ),
          )}
        </section>
      ))}
    </>
  );
};
