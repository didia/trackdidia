import { useTranslation } from "react-i18next";

/** Sits beside a section's save button while its fields differ from what is stored. */
export const UnsavedMark = ({ when }: { when: boolean }) => {
  const { t } = useTranslation("settings");
  return when ? (
    <span className="unsaved-mark" role="status">
      {t("unsaved")}
    </span>
  ) : null;
};
