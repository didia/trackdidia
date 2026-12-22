import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { allPrincipleDefinitions, orderPrinciples } from "../domain/definitions";
import type { PrincipleKey, PrincipleSettings } from "../domain/types";

/** Rename, reorder and choose the principles that are tracked. Keys and past answers never change. */
export const PrincipleEditor = () => {
  const { t } = useTranslation("history");
  const { settings, updateSettings } = useAppContext();
  const current = settings.principles;
  const ordered = orderPrinciples(allPrincipleDefinitions, current.order);
  const save = (patch: (value: PrincipleSettings) => PrincipleSettings) =>
    void updateSettings((all) => ({ ...all, principles: patch(all.principles) }));

  const move = (index: number, step: number) => {
    const order = ordered.map((definition) => definition.key);
    [order[index], order[index + step]] = [order[index + step], order[index]];
    save((value) => ({ ...value, order }));
  };
  const toggle = (key: PrincipleKey, tracked: boolean) =>
    save((value) => ({
      ...value,
      hidden: tracked ? value.hidden.filter((other) => other !== key) : [...value.hidden, key],
    }));

  return (
    <details className="goal-details">
      <summary>{t("principlesPage.edit.title")}</summary>
      <p className="muted-copy">{t("principlesPage.edit.note")}</p>
      <ul className="principle-editor">
        {ordered.map((definition, index) => {
          const tracked = !current.hidden.includes(definition.key);
          const name = current.names[definition.key] ?? definition.label;
          return (
            <li key={definition.key}>
              <input
                type="checkbox"
                aria-label={t("principlesPage.edit.track", { name })}
                checked={tracked}
                disabled={tracked && current.hidden.length >= ordered.length - 1}
                onChange={(event) => toggle(definition.key, event.target.checked)}
              />
              <input
                type="text"
                aria-label={t("principlesPage.edit.name", { name })}
                defaultValue={name}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (next === name) {
                    return;
                  }
                  save((value) => {
                    const { [definition.key]: _previous, ...names } = value.names;
                    return { ...value, names: next ? { ...names, [definition.key]: next } : names };
                  });
                }}
              />
              <button
                type="button"
                className="button button--ghost"
                aria-label={t("principlesPage.edit.up", { name })}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="button button--ghost"
                aria-label={t("principlesPage.edit.down", { name })}
                disabled={index === ordered.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
};
