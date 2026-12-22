import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantInbox } from "../../app/use-assistant-inbox";
import { describeAction } from "../../domain/assistant/describe";
import type { AssistantAction, AssistantDecisionReason } from "../../domain/assistant/types";
import { formatTimestamp } from "../../lib/format";
import { ChangeLines } from "./ChangeLines";
import { actionContent, actionSubject } from "./day-text";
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

/** The reasons the journal can give when a proposal no longer applies. */
const REFUSAL_KEYS = {
  "task not found": "taskNotFound",
  "task is not active": "taskNotActive",
  "project not found": "projectNotFound",
  "a planned task needs a project": "plannedNeedsProject",
  "a scheduled task needs a date": "scheduledNeedsDate",
  "unknown context": "unknownContext",
  "goal not found": "goalNotFound",
  "transaction not found": "transactionNotFound",
  "already in this category": "alreadyCategorized",
  "this month is closed": "monthClosed",
  "the amount changed": "amountChanged",
  "finance is turned off": "financeOff",
  "nothing to cover from this envelope": "nothingToCover",
  "a rule already does this": "ruleExists",
  "this is already a recurring bill": "billExists",
  "already a transfer": "alreadyTransfer",
  "this transaction is already split": "alreadySplit",
  "already answered": "alreadyAnswered",
  "the app already has this value": "calculated",
} as const;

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
  const card = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // E and R lead into what they opened, so the keyboard keeps going.
  useEffect(() => {
    if (editing || refusing) {
      panel.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    }
  }, [editing, refusing]);

  const { data } = inbox;
  if (!data) return null;

  const taskId = "taskId" in action.request ? action.request.taskId : null;
  const current = taskId ? (data.tasks.get(taskId) ?? null) : null;
  const { lines } = describeAction(action, current);
  const subject = actionSubject(t, data, action);
  const replaced = data.replacedNotes.get(action.id);
  const client = data.clients.find((candidate) => candidate.id === action.clientId);
  const notice = inbox.notices[action.id];
  const busy = inbox.isBusy(action.id);
  const editable = canEditRequest(action.request);
  const typeLabel = t(`actionType.${action.actionType}`);

  /** Once this card is gone, the next one (or the one before) takes the focus. */
  const thenMoveOn = async (decide: () => Promise<unknown>) => {
    const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-assistant-card]"));
    const index = card.current ? cards.indexOf(card.current) : -1;
    const neighbour = cards[index + 1] ?? cards[index - 1];
    await decide();
    window.setTimeout(() => {
      if (!card.current?.isConnected && document.activeElement === document.body) {
        neighbour?.focus();
      }
    }, 0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Shortcuts belong to the card itself, never to a field or button inside it.
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const key = event.key.toLowerCase();
    // A held key decides nothing twice, and an open panel is answered in the panel.
    const deciding = !event.repeat && !editing && !refusing;
    // After "changed since", only the confirm button accepts.
    if (key === "a" && deciding && notice?.kind !== "stale") {
      void thenMoveOn(() => inbox.accept(action));
    } else if (key === "e" && deciding && editable) setEditing(true);
    else if (key === "r" && deciding) setRefusing(true);
    else if (event.key === "ArrowDown") focusSibling(event.currentTarget, 1);
    else if (event.key === "ArrowUp") focusSibling(event.currentTarget, -1);
    else return;
    event.preventDefault();
  };

  return (
    <article
      ref={card}
      className="assistant-card"
      data-assistant-card
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes its keyboard shortcuts.
      tabIndex={0}
      aria-label={`${typeLabel} : ${subject}`}
      onKeyDown={onKeyDown}
    >
      <p className="assistant-card__subject">{subject || t("value.unknownTask")}</p>
      <ChangeLines lines={lines} data={data} />
      {actionContent(t, data, action).map((line) => (
        <p className="assistant-card__content" key={line}>
          {line}
        </p>
      ))}
      {replaced ? <p className="muted-copy">{t("coach.replaces", { text: replaced })}</p> : null}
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
            ? t("notice.refused", {
                reason: t(
                  `reason.${REFUSAL_KEYS[notice.reason as keyof typeof REFUSAL_KEYS] ?? "other"}`,
                ),
              })
            : t(`notice.${notice.kind}`)}
        </p>
      ) : null}

      <div ref={panel}>
        {editing ? (
          <ProposalEditor
            request={action.request}
            current={current}
            busy={busy}
            onCancel={() => setEditing(false)}
            onSubmit={(request, openedAt) => {
              const seen = notice?.kind === "stale" ? notice.seen : openedAt;
              // The form stays, with what you typed, until it is applied.
              void thenMoveOn(() => inbox.accept(action, { request, seen }));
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
                onClick={() => void thenMoveOn(() => inbox.dismiss(action, reason))}
              >
                {t(`refuse.reason.${reason}`)}
              </button>
            ))}
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => void thenMoveOn(() => inbox.dismiss(action))}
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
              onClick={(event) => {
                // The second click of a double click has not read the notice.
                if (event.detail > 1) return;
                const seen = notice?.kind === "stale" ? notice.seen : undefined;
                void thenMoveOn(() => inbox.accept(action, { seen }));
              }}
            >
              {notice?.kind === "stale" ? t("acceptCurrent") : t("accept")}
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
      </div>
    </article>
  );
};
