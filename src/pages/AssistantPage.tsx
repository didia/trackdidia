import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { useAssistantInbox } from "../app/use-assistant-inbox";
import { CoachList } from "../components/assistant/CoachList";
import { EarnedAutonomy } from "../components/assistant/EarnedAutonomy";
import { HistoryTable } from "../components/assistant/HistoryTable";
import { PendingList } from "../components/assistant/PendingList";
import { isDone, RunList } from "../components/assistant/RunList";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";

export const AssistantPage = () => {
  const { t } = useTranslation("assistant");
  const { settings, updateSettings } = useAppContext();
  const inbox = useAssistantInbox();
  const { data, failed } = inbox;
  const [pauseFailed, setPauseFailed] = useState(false);
  const togglePause = async () => {
    setPauseFailed(false);
    try {
      await updateSettings((current) => ({
        ...current,
        assistantPaused: !current.assistantPaused,
      }));
    } catch {
      setPauseFailed(true);
    }
  };
  const pending = data?.actions.filter((action) => action.status === "proposed") ?? [];
  const waiting = pending.length + (data?.coach.length ?? 0);

  return (
    <div className="page">
      <PageHeader
        eyebrow={t("hero.eyebrow")}
        title={t("hero.title")}
        copy={t("hero.copy")}
        actions={
          <button
            className="button"
            type="button"
            aria-pressed={settings.assistantPaused}
            onClick={() => void togglePause()}
          >
            {settings.assistantPaused ? t("resume") : t("pause")}
          </button>
        }
      />
      {settings.assistantPaused ? <p className="banner">{t("paused")}</p> : null}
      {pauseFailed ? (
        <p className="banner" role="alert">
          {t("notice.error")}
        </p>
      ) : null}
      {inbox.expired ? (
        <p className="banner" role="status">
          {t("notice.expired")}
        </p>
      ) : null}
      {failed ? (
        <div className="banner" role="alert">
          <p>{t("loadError")}</p>
          <button className="button" type="button" onClick={() => void inbox.reload()}>
            {t("retry")}
          </button>
        </div>
      ) : null}

      {data ? (
        <>
          <EarnedAutonomy />

          <SectionCard title={t("decide.title")} subtitle={t("decide.subtitle")}>
            {waiting === 0 ? <p className="muted-copy">{t("decide.empty")}</p> : null}
            <PendingList actions={pending} inbox={inbox} />
            <CoachList proposals={data.coach} inbox={inbox} />
          </SectionCard>

          <SectionCard title={t("done.title")} subtitle={t("done.subtitle")}>
            {data.actions.some(isDone) ? (
              <RunList runs={data.runs} actions={data.actions} inbox={inbox} />
            ) : (
              <p className="muted-copy">{t("done.empty")}</p>
            )}
          </SectionCard>

          <SectionCard title={t("history.title")}>
            <HistoryTable data={data} />
          </SectionCard>

          {data.clients.length === 0 ? (
            <p className="muted-copy">
              {t("noClient")} <Link to="/parametres?section=connexions">{t("openSettings")}</Link>
            </p>
          ) : null}
        </>
      ) : failed ? null : (
        <p className="muted-copy">{t("loading")}</p>
      )}
    </div>
  );
};
