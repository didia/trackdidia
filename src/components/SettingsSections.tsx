import { createContext, type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";

export const SETTINGS_SECTIONS = [
  "general",
  "quotidien",
  "ia",
  "finances",
  "connexions",
  "sauvegarde",
  "avance",
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

const ActiveSection = createContext<SettingsSectionId>("general");

/** A side menu that shows one group of settings at a time, chosen by `?section=`. */
export const SettingsSections = ({
  available,
  children,
}: {
  available: readonly SettingsSectionId[];
  children: ReactNode;
}) => {
  const { t } = useTranslation("settings");
  const [params] = useSearchParams();
  const requested = params.get("section");
  const active = available.find((id) => id === requested) ?? available[0] ?? "general";

  return (
    <div className="settings-layout">
      <nav className="settings-menu" aria-label={t("hero.sections")}>
        {available.map((id) => (
          <Link
            key={id}
            to={`?section=${id}`}
            replace
            aria-current={id === active ? "page" : undefined}
          >
            {t(`sections.${id}`)}
          </Link>
        ))}
      </nav>
      <div className="settings-layout__content">
        <ActiveSection.Provider value={active}>{children}</ActiveSection.Provider>
      </div>
    </div>
  );
};

/** Hidden rather than unmounted, so a half-typed field survives a look at another group. */
export const SettingsGroup = ({ id, children }: { id: SettingsSectionId; children: ReactNode }) => (
  <div className="settings-group" hidden={useContext(ActiveSection) !== id}>
    {children}
  </div>
);
