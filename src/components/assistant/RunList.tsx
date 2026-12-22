import { useTranslation } from "react-i18next";
import type { AssistantInbox } from "../../app/use-assistant-inbox";
import { isDayRequest } from "../../domain/assistant/day-requests";
import { describeAction } from "../../domain/assistant/describe";
import type { AssistantAction, AssistantRun } from "../../domain/assistant/types";
import { formatTimestamp } from "../../lib/format";
import { ChangeLines } from "./ChangeLines";
import { actionSubject, dayContent } from "./day-text";
import { formatValue } from "./format";

export const isDone = (action: AssistantAction): boolean =>
  action.status === "applied" ||
  action.status === "accepted" ||
  action.status === "answered" ||
  action.status === "undone";

/** What was done, run by run, with undo for one change or for the whole run. */
export const RunList = ({
  runs,
  actions,
  inbox,
}: {
  runs: AssistantRun[];
  actions: AssistantAction[];
  inbox: AssistantInbox;
}) => {
  const { t } = useTranslation("assistant");
  const { t: tGtd } = useTranslation("gtd");
  const { data } = inbox;
  if (!data) return null;

  return (
    <>
      {runs.map((run) => {
        const done = actions.filter((action) => action.runId === run.id && isDone(action));
        if (done.length === 0) return null;
        const undoable = done.filter((action) => action.status !== "undone" && action.changes);
        const client = data.clients.find((candidate) => candidate.id === run.clientId);
        const title = t("run.title", {
          kind: t(`run.kind.${run.kind}`),
          client: client?.name ?? t("value.unknownClient"),
          when: formatTimestamp(run.startedAt),
        });
        return (
          <section key={run.id} aria-label={title}>
            <header className="assistant-group__header">
              <h3>{title}</h3>
              {undoable.length > 1 ? (
                <button
                  className="button"
                  type="button"
                  disabled={inbox.isBusy(run.id)}
                  onClick={() =>
                    void inbox.undo(
                      run.id,
                      undoable.map((action) => action.id),
                    )
                  }
                >
                  {t("run.undoAll")}
                </button>
              ) : null}
            </header>
            {inbox.notices[run.id] ? (
              <p className="banner" role="alert">
                {t("notice.error")}
              </p>
            ) : null}
            {run.summary ? <p className="assistant-card__reason">{run.summary}</p> : null}
            {done.map((action) => {
              const taskId = action.entityType === "gtd_tasks" ? action.entityId : "";
              const { lines } = describeAction(action, data.tasks.get(taskId) ?? null);
              const subject = actionSubject(t, data, action);
              const notice = inbox.notices[action.id];
              return (
                <article className="assistant-card" key={action.id} aria-label={subject}>
                  <p className="assistant-card__subject">
                    {t(`actionType.${action.actionType}`)} : {subject}
                  </p>
                  <ChangeLines lines={lines} data={data} />
                  {isDayRequest(action.request)
                    ? dayContent(t, data, action.request).map((line) => (
                        <p className="assistant-card__content" key={line}>
                          {line}
                        </p>
                      ))
                    : null}
                  {notice?.kind === "conflict" ? (
                    <div className="banner" role="status">
                      <p>{t("notice.conflict")}</p>
                      <ul>
                        {notice.conflicts.map((conflict) => (
                          <li key={`${conflict.id}-${conflict.field}`}>
                            {conflict.field === "used" || conflict.field === "missing"
                              ? t(`conflict.${conflict.field}`)
                              : t("conflict.field", {
                                  field: t(`field.${conflict.field}`, {
                                    defaultValue: conflict.field,
                                  }),
                                  value: formatValue(
                                    t,
                                    tGtd,
                                    data,
                                    conflict.field,
                                    conflict.current,
                                  ),
                                })}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : notice ? (
                    <p className="banner" role="status">
                      {t(notice.kind === "unavailable" ? "notice.unavailable" : "notice.error")}
                    </p>
                  ) : null}
                  {action.status === "undone" ? (
                    <p className="muted-copy">{t("status.undone")}</p>
                  ) : action.changes ? (
                    <div className="form-actions">
                      <button
                        className="button"
                        type="button"
                        disabled={inbox.isBusy(action.id)}
                        onClick={() => void inbox.undo(action.id, [action.id])}
                      >
                        {t("undo")}
                      </button>
                    </div>
                  ) : (
                    <p className="muted-copy">{t("noUndo")}</p>
                  )}
                </article>
              );
            })}
          </section>
        );
      })}
    </>
  );
};
