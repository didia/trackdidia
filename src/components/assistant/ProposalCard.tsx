import { type KeyboardEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantInbox } from "../../app/use-assistant-inbox";
import { describeAction } from "../../domain/assistant/describe";
import type { AssistantAction, AssistantDecisionReason } from "../../domain/assistant/types";
import { formatTimestamp } from "../../lib/format";
import { ChangeLines } from "./ChangeLines";
import { canEditRequest, ProposalEditor } from "./ProposalEditor";

const DECISION_REASONS: AssistantDecisionReason[] = [
  "not_now",
  "wrong",
  "not_useful",
  "already_done",
];

/** Moves focus to the card before or after this one, for the arrow keys. */
const focusSibling = (card: HTMLElement, step: 1 | -1) => {
  const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-assistant-card]"));
  cards[cards.indexOf(card) + step]?.focus();
};

export const ProposalCard = ({
  action,
  inbox,
}: {
  action: AssistantAction;
  inbox: AssistantInbox;
}) => {
  const { t } = useTranslation("assistant");
  const [editing, setEditing] = useState(false);
  const [refusing, setRefusing] = useState(false);
  const { data } = inbox;
  if (!data) return null;

  const taskId = "taskId" in action.request ? action.request.taskId : null;
  const current = taskId ? (data.tasks.get(taskId) ?? null) : null;
  const { subject, lines } = describeAction(action, current);
  const client = data.clients.find((candidate) => candidate.id === action.clientId);
  const notice = inbox.notices[action.id];
  const busy = inbox.isBusy(action.id);
  const editable = canEditRequest(action.request);
  const typeLabel = t(`actionType.${action.actionType}`);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Shortcuts belong to the card itself, never to a field or button inside it.
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "a") void inbox.accept(action);
    else if (key === "e" && editable) setEditing(true);
    else if (key === "r") setRefusing(true);
    else if (event.key === "ArrowDown") focusSibling(event.currentTarget, 1);
    else if (event.key === "ArrowUp") focusSibling(event.currentTarget, -1);
    else return;
    event.preventDefault();
  };

  return (
    <article
      className="assistant-card"
      data-assistant-card
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes its keyboard shortcuts.
      tabIndex={0}
      aria-label={`${typeLabel} : ${subject}`}
      onKeyDown={onKeyDown}
    >
      <p className="assistant-card__subject">{subject || t("value.unknownTask")}</p>
      <ChangeLines lines={lines} data={data} />
      {action.reason ? <p className="assistant-card__reason">{action.reason}</p> : null}
      <p className="muted-copy">
        {t("from", {
          client: client?.name ?? t("value.unknownClient"),
          when: formatTimestamp(action.createdAt),
        })}
      </p>

      {notice ? (
        <p className="banner" role="status">
          {notice.kind === "refused"
            ? t("notice.refused", { reason: notice.reason })
            : t(`notice.${notice.kind}`)}
        </p>
      ) : null}

      {editing ? (
        <ProposalEditor
          request={action.request}
          current={current}
          onCancel={() => setEditing(false)}
          onSubmit={(request) => {
            setEditing(false);
            void inbox.accept(action, request);
          }}
        />
      ) : refusing ? (
        <fieldset className="form-actions">
          <legend>{t("refuse.why")}</legend>
          {DECISION_REASONS.map((reason) => (
            <button
              key={reason}
              className="button"
              type="button"
              disabled={busy}
              onClick={() => void inbox.dismiss(action, reason)}
            >
              {t(`refuse.reason.${reason}`)}
            </button>
          ))}
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => void inbox.dismiss(action)}
          >
            {t("refuse.noReason")}
          </button>
          <button className="button" type="button" onClick={() => setRefusing(false)}>
            {t("editor.cancel")}
          </button>
        </fieldset>
      ) : (
        <div className="form-actions">
          <button
            className="button button--primary"
            type="button"
            disabled={busy}
            onClick={() => void inbox.accept(action)}
          >
            {t("accept")}
          </button>
          {editable ? (
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              {t("edit")}
            </button>
          ) : null}
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => setRefusing(true)}
          >
            {t("refuse.label")}
          </button>
        </div>
      )}
    </article>
  );
};
