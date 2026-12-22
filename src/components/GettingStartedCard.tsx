import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { isBackupDestinationConfigured } from "../lib/backup";
import { SectionCard } from "./SectionCard";

/** A short setup list on Today. It goes away once dismissed or once every step is done. */
export const GettingStartedCard = () => {
  const { t } = useTranslation("today");
  const { settings, updateSettings } = useAppContext();
  const steps = [
    {
      key: "principles",
      done: false,
      to: "/principes",
    },
    {
      key: "backup",
      done: isBackupDestinationConfigured(settings.backupDestinationDir),
      to: "/parametres?section=sauvegarde",
    },
    {
      key: "features",
      done: settings.aiEnabled || settings.financeEnabled || settings.relationshipDrawsEnabled,
      to: "/parametres?section=ia",
    },
  ] as const;

  // Someone with a backup folder has already set the app up.
  if (settings.setupDismissed || steps[1].done) {
    return null;
  }

  return (
    <SectionCard title={t("setup.title")} subtitle={t("setup.subtitle")}>
      <ul className="setup-steps">
        {steps.map((step) => (
          <li key={step.key}>
            <Link to={step.to}>{t(`setup.${step.key}`)}</Link>
            {step.done ? <span className="muted-copy">{t("setup.done")}</span> : null}
          </li>
        ))}
      </ul>
      <button
        className="button button--ghost"
        type="button"
        onClick={() => void updateSettings((current) => ({ ...current, setupDismissed: true }))}
      >
        {t("setup.dismiss")}
      </button>
    </SectionCard>
  );
};
