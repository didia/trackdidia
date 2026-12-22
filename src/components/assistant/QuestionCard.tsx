import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantInbox } from "../../app/use-assistant-inbox";
import { MAX_ANSWER_LENGTH } from "../../domain/assistant/day-requests";
import type { AssistantAction } from "../../domain/assistant/types";
import { metricDefinitions } from "../../domain/definitions";
import { formatTimestamp } from "../../lib/format";
import { daySubject } from "./day-text";

/** A question left for you. Your answer is saved as your own entry; no model is called. */
export const QuestionCard = ({
  action,
  inbox,
}: {
  action: AssistantAction;
  inbox: AssistantInbox;
}) => {
  const { t } = useTranslation("assistant");
  const [value, setValue] = useState("");
  const { data } = inbox;
  const { request } = action;
  if (!data || request.type !== "ask_question") return null;

  const { about } = request;
  const definition =
    about.kind === "metric" ? metricDefinitions.find((item) => item.key === about.key) : null;
  const subject = daySubject(t, data, request);
  const client = data.clients.find((candidate) => candidate.id === action.clientId);
  const notice = inbox.notices[action.id];
  const busy = inbox.isBusy(action.id);

  return (
    <article className="assistant-card" data-assistant-card aria-label={subject}>
      <p className="assistant-card__subject">{request.question}</p>
      <p className="muted-copy">{subject}</p>
      <p className="muted-copy">
        {t("from", {
          client: client?.name ?? t("value.unknownClient"),
          when: formatTimestamp(action.createdAt),
        })}
      </p>
      {notice ? (
        <p className="banner" role="status">
          {notice.kind === "refused" ? t("question.invalid") : t("notice.error")}
        </p>
      ) : null}
      {about.kind === "principle" ? (
        <div className="form-actions">
          <button
            className="button button--primary"
            type="button"
            disabled={busy}
            onClick={() => void inbox.answer(action, true)}
          >
            {t("question.yes")}
          </button>
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => void inbox.answer(action, false)}
          >
            {t("question.no")}
          </button>
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => void inbox.dismiss(action)}
          >
            {t("question.skip")}
          </button>
        </div>
      ) : (
        <form
          className="assistant-editor"
          onSubmit={(event) => {
            event.preventDefault();
            const answer = about.kind === "metric" ? Number(value) : value.trim();
            void inbox.answer(action, answer);
          }}
        >
          <label>
            <span>
              {definition ? `${definition.label} (${definition.unit})` : t("question.label")}
            </span>
            {about.kind === "metric" ? (
              <input
                type="number"
                min={definition?.min}
                max={definition?.max}
                step="any"
                required
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            ) : (
              <textarea
                rows={2}
                maxLength={MAX_ANSWER_LENGTH}
                required
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            )}
          </label>
          <div className="form-actions">
            <button className="button button--primary" type="submit" disabled={busy}>
              {t("question.submit")}
            </button>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => void inbox.dismiss(action)}
            >
              {t("question.skip")}
            </button>
          </div>
        </form>
      )}
    </article>
  );
};
