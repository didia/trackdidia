import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../app/app-context";
import { commitmentsReading, stampAfter, yearPlanFor } from "../domain/commitments";
import { metricsInList, principlesInList, yearListFor } from "../domain/definitions";
import type { AppSettings, ListSettings, PrincipleKey, YearList } from "../domain/types";

type Kind = "principles" | "metrics";

/**
 * Choose, add, rename and order the principles or metrics of a year. Keys and past answers never
 * change, and a year's list leaves the years before it as they were.
 */
export const ListEditor = ({ kind }: { kind: Kind }) => {
  const { t } = useTranslation("history");
  const { settings, updateSettings, calendarDay } = useAppContext();
  const thisYear = Number(calendarDay.slice(0, 4));
  const [year, setYear] = useState(String(thisYear));
  const [draft, setDraft] = useState("");
  const id = useId();

  const current = yearListFor(settings.yearLists, year, settings.principles);
  const list = current[kind] as ListSettings<string>;
  const entries: Array<{ key: string; label: string }> =
    kind === "principles" ? principlesInList(current) : metricsInList(current);
  const trackedCount = entries.filter(({ key }) => !list.hidden.includes(key)).length;
  // A commitment keeps asking a principle it reads, whether or not the list tracks it.
  const plan = kind === "principles" ? yearPlanFor(settings.yearPlans, `${year}-01-01`) : null;

  // The first change to a year copies the list it was following.
  const save = (patch: (value: ListSettings<string>) => ListSettings<string>) =>
    void updateSettings((all: AppSettings) => {
      const base = yearListFor(all.yearLists, year, all.principles);
      const next = {
        ...base,
        [kind]: patch(base[kind] as ListSettings<string>),
        [`${kind}UpdatedAt`]: stampAfter(base[`${kind}UpdatedAt`]),
      } as YearList;
      return { ...all, yearLists: { ...all.yearLists, [year]: next } };
    });

  const move = (index: number, step: number) => {
    const order = entries.map(({ key }) => key);
    [order[index], order[index + step]] = [order[index + step], order[index]];
    save((value) => ({ ...value, order }));
  };
  const toggle = (key: string, tracked: boolean) =>
    save((value) => ({
      ...value,
      hidden: tracked ? value.hidden.filter((other) => other !== key) : [...value.hidden, key],
    }));
  const add = () => {
    const label = draft.trim();
    if (!label) {
      return;
    }
    const key = `custom_${crypto.randomUUID().slice(0, 8)}`;
    save((value) => ({ ...value, added: [...value.added, { key, label }] }));
    setDraft("");
  };

  return (
    <details className="goal-details">
      <summary>{t(`listEditor.${kind}.title`)}</summary>
      <p className="muted-copy">{t("listEditor.note")}</p>
      <label className="stacked-field">
        <span>{t("listEditor.year")}</span>
        <select value={year} onChange={(event) => setYear(event.target.value)}>
          <option value={thisYear}>{thisYear}</option>
          <option value={thisYear + 1}>{thisYear + 1}</option>
        </select>
      </label>
      <ul className="principle-editor">
        {entries.map(({ key, label: name }, index) => {
          const tracked = !list.hidden.includes(key);
          const readers = commitmentsReading(plan, key as PrincipleKey);
          const noteId = readers.length > 0 ? `${id}-${key}` : undefined;
          return (
            <li key={`${year}-${key}`}>
              <input
                type="checkbox"
                aria-label={t("listEditor.track", { name })}
                aria-describedby={noteId}
                checked={tracked}
                disabled={tracked && trackedCount <= 1}
                onChange={(event) => toggle(key, event.target.checked)}
              />
              <input
                type="text"
                aria-label={t("listEditor.name", { name })}
                defaultValue={name}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (next === name) {
                    return;
                  }
                  save((value) => {
                    const { [key]: _previous, ...names } = value.names;
                    return { ...value, names: next ? { ...names, [key]: next } : names };
                  });
                }}
              />
              <button
                type="button"
                className="button button--ghost"
                aria-label={t("listEditor.up", { name })}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="button button--ghost"
                aria-label={t("listEditor.down", { name })}
                disabled={index === entries.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
              {noteId ? (
                <small id={noteId} className="muted-copy principle-editor__planned">
                  {t("listEditor.principles.planned", {
                    count: readers.length,
                    names: readers.map(({ label }) => `« ${label} »`).join(", "),
                  })}
                </small>
              ) : null}
            </li>
          );
        })}
      </ul>
      <form
        className="list-editor__add"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <input
          type="text"
          aria-label={t(`listEditor.${kind}.new`)}
          placeholder={t(`listEditor.${kind}.new`)}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className="button" disabled={!draft.trim()}>
          {t("listEditor.add")}
        </button>
      </form>
    </details>
  );
};
