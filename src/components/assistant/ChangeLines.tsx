import { useTranslation } from "react-i18next";
import type { AssistantData } from "../../app/use-assistant-inbox";
import type { ChangeLine } from "../../domain/assistant/describe";
import { formatValue } from "./format";

/** Field by field, before → after. */
export const ChangeLines = ({ lines, data }: { lines: ChangeLine[]; data: AssistantData }) => {
  const { t } = useTranslation("assistant");
  const { t: tGtd } = useTranslation("gtd");
  if (lines.length === 0) return null;
  return (
    <ul className="assistant-lines">
      {lines.map((line) => (
        <li key={line.field}>
          <span className="muted-copy">{t(`field.${line.field}`)} : </span>
          {"before" in line ? (
            <>
              <span>{formatValue(t, tGtd, data, line.field, line.before)}</span>
              <span aria-hidden="true"> → </span>
              <span className="visually-hidden">{t("becomes")}</span>
            </>
          ) : null}
          <strong>{formatValue(t, tGtd, data, line.field, line.after)}</strong>
        </li>
      ))}
    </ul>
  );
};
