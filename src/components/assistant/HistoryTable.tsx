import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AssistantData } from "../../app/use-assistant-inbox";
import { describeAction } from "../../domain/assistant/describe";
import { formatTimestamp } from "../../lib/format";

/** The journal keeps months of actions: the table shows the latest ones. */
const HISTORY_ROWS = 200;

/** Who, what, when and why, filterable by client. */
export const HistoryTable = ({ data }: { data: AssistantData }) => {
  const { t } = useTranslation("assistant");
  const [clientId, setClientId] = useState("");
  const shown = data.actions
    .filter((action) => !clientId || action.clientId === clientId)
    .slice(0, HISTORY_ROWS);
  const names = new Map(data.clients.map((client) => [client.id, client.name]));

  return (
    <>
      <label className="assistant-filter">
        <span>{t("history.client")}</span>
        <select value={clientId} onChange={(event) => setClientId(event.target.value)}>
          <option value="">{t("history.allClients")}</option>
          {data.clients.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </select>
      </label>
      {shown.length === 0 ? (
        <p className="muted-copy">{t("history.empty")}</p>
      ) : (
        <div className="assistant-history">
          <table>
            <thead>
              <tr>
                <th>{t("history.when")}</th>
                <th>{t("history.who")}</th>
                <th>{t("history.what")}</th>
                <th>{t("history.why")}</th>
                <th>{t("history.state")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((action) => {
                const taskId = action.entityType === "gtd_tasks" ? action.entityId : "";
                const { subject } = describeAction(action, data.tasks.get(taskId) ?? null);
                return (
                  <tr key={action.id}>
                    <td>{formatTimestamp(action.createdAt)}</td>
                    <td>{names.get(action.clientId) ?? t("value.unknownClient")}</td>
                    <td>
                      {t(`actionType.${action.actionType}`)} : {subject}
                    </td>
                    <td>{action.reason}</td>
                    <td>
                      {t(`status.${action.status}`)}
                      {action.decisionReason
                        ? ` (${t(`refuse.reason.${action.decisionReason}`)})`
                        : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
};
