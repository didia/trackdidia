import { useEffect, useMemo, useState } from "react";
import { useSessionState } from "../app/use-session-state";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAppContext } from "../app/app-context";
import { HistoryCalendar } from "../components/HistoryCalendar";
import { JournalTabs } from "../components/JournalTabs";
import { PageHeader } from "../components/PageHeader";
import { SectionCard } from "../components/SectionCard";
import {
  buildJournalFeed,
  isCompleteJournalCustomRange,
  resolveJournalDateRange,
  JOURNAL_ALL_TIME,
  searchJournalFeed,
  type JournalFeedItem,
  type JournalKind,
  type JournalKindFilter,
  type JournalPeriodPreset,
  type JournalSortOrder,
} from "../domain/journal-feed";
import type { DailyEntry, MonthlyReviewSectionKey, WeeklyRitualSectionKey } from "../domain/types";
import { atLocalNoon, formatDateLong } from "../lib/date";
import { PageLoading } from "../components/PageLoading";

const formatMonthYear = (date: string): string =>
  new Intl.DateTimeFormat("fr-CA", {
    month: "long",
    year: "numeric",
  }).format(atLocalNoon(date));

/** 29 February looks back to 28 February. */
const sameDayLastYear = (date: string): string => {
  const previous = `${Number(date.slice(0, 4)) - 1}${date.slice(4)}`;
  return previous.endsWith("-02-29") ? `${previous.slice(0, 4)}-02-28` : previous;
};

export const JournalPage = () => {
  const { t } = useTranslation("journal");
  const { t: tHistory } = useTranslation("history");
  const { t: tReviews } = useTranslation("reviews");
  const { repository, calendarDay } = useAppContext();
  const [period, setPeriod] = useSessionState<JournalPeriodPreset>("journal.period", "recent");
  const location = useLocation();
  const requested = (location.state as { query?: string } | null)?.query;
  const [query, setQuery] = useState(requested ?? "");
  // A search from the capture window can arrive while this page is already open.
  useEffect(() => {
    if (requested) {
      setQuery(requested);
    }
  }, [requested]);
  const searching = query.trim() !== "";
  const navigate = useNavigate();
  const [days, setDays] = useState<DailyEntry[]>([]);
  useEffect(() => {
    let cancelled = false;
    void repository.listDailyEntries(90).then((list) => {
      if (!cancelled) {
        setDays(list);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [calendarDay, repository]);
  const [yearAgo, setYearAgo] = useState<DailyEntry | null>(null);
  const [customStartDate, setCustomStartDate] = useSessionState("journal.from", "");
  const [customEndDate, setCustomEndDate] = useSessionState("journal.to", "");
  const [kind, setKind] = useSessionState<JournalKindFilter>("journal.kind", "all");
  const [sort, setSort] = useSessionState<JournalSortOrder>("journal.sort", "newerFirst");
  const [items, setItems] = useState<JournalFeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);

  const range = useMemo(() => {
    // A search looks through everything, whatever period is picked.
    if (searching) {
      return JOURNAL_ALL_TIME;
    }
    if (
      period === "custom" &&
      !isCompleteJournalCustomRange({ startDate: customStartDate, endDate: customEndDate })
    ) {
      return null;
    }

    return resolveJournalDateRange(period, calendarDay, {
      startDate: customStartDate,
      endDate: customEndDate,
    });
  }, [calendarDay, customEndDate, customStartDate, period, searching]);

  useEffect(() => {
    let cancelled = false;
    void repository.getDailyEntry(sameDayLastYear(calendarDay)).then((entry) => {
      if (!cancelled) {
        setYearAgo(entry);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [calendarDay, repository]);

  const shown = useMemo(() => searchJournalFeed(items, query), [items, query]);
  const memory = yearAgo?.nightReflection.trim() || yearAgo?.morningIntention.trim() || "";

  useEffect(() => {
    let cancelled = false;

    if (!range) {
      setItems([]);
      setLoading(false);
      setHasLoaded(true);
      return;
    }

    const load = async () => {
      setLoading(true);
      const includeDaily = kind === "all" || kind === "daily";
      const includeWeekly = kind === "all" || kind === "weekly";
      const includeMonthly = kind === "all" || kind === "monthly";
      const [dailyEntries, weeklyReviews, monthlyReviews] = await Promise.all([
        includeDaily
          ? repository.listDailyEntriesInRange(range.startDate, range.endDate)
          : Promise.resolve([]),
        includeWeekly
          ? repository.listWeeklyReviewsOverlapping(range.startDate, range.endDate)
          : Promise.resolve([]),
        includeMonthly
          ? repository.listMonthlyReviewsOverlapping(range.startDate, range.endDate)
          : Promise.resolve([]),
      ]);

      if (cancelled) {
        return;
      }

      setItems(
        buildJournalFeed({
          dailyEntries,
          weeklyReviews,
          monthlyReviews,
          range,
          kind,
          sort,
        }),
      );
      setLoading(false);
      setHasLoaded(true);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [kind, range, repository, sort]);

  const handlePeriodChange = (nextPeriod: JournalPeriodPreset) => {
    if (nextPeriod === "custom") {
      const currentRange = resolveJournalDateRange(period, calendarDay, {
        startDate: customStartDate,
        endDate: customEndDate,
      });
      setCustomStartDate(currentRange.startDate);
      setCustomEndDate(currentRange.endDate);
    }
    setPeriod(nextPeriod);
  };

  const fieldLabel = (itemKind: JournalKind, key: string): string => {
    if (itemKind === "daily") {
      return tHistory(`editor.${key as "morningIntention" | "nightReflection" | "tomorrowFocus"}`);
    }
    if (itemKind === "weekly") {
      return tReviews(`weekly.ritual.${key as WeeklyRitualSectionKey}.title`);
    }
    return tReviews(`monthly.ritual.${key as MonthlyReviewSectionKey}.title`);
  };

  const periodLabel = (item: JournalFeedItem): string => {
    if (item.kind === "daily") {
      return formatDateLong(item.periodStartDate);
    }
    if (item.kind === "weekly") {
      return t("card.weekPeriod", {
        start: formatDateLong(item.periodStartDate),
        end: formatDateLong(item.periodEndDate),
      });
    }
    return formatMonthYear(item.periodStartDate);
  };

  if (loading && !hasLoaded) {
    return <PageLoading label={t("loading")} />;
  }

  return (
    <div className="page">
      <PageHeader eyebrow={t("hero.eyebrow")} title={t("hero.title")} copy={t("hero.copy")} />

      <JournalTabs />

      {days.length > 0 ? (
        <SectionCard title={t("calendar.title")} subtitle={t("calendar.subtitle")}>
          <HistoryCalendar
            entries={days}
            selectedDate=""
            onSelect={(date) => navigate(`/historique?date=${date}`)}
          />
        </SectionCard>
      ) : null}

      {memory && yearAgo ? (
        <SectionCard title={t("yearAgo.title")} subtitle={formatDateLong(yearAgo.date)}>
          <p className="journal-feed-card__text">{memory}</p>
          <Link className="button button--ghost" to={`/historique?date=${yearAgo.date}`}>
            {t("yearAgo.open")}
          </Link>
        </SectionCard>
      ) : null}

      <SectionCard title={t("filters.title")} subtitle={t("filters.subtitle")}>
        <label className="stacked-field">
          <span>{t("filters.search")}</span>
          <input
            type="search"
            value={query}
            placeholder={t("filters.searchPlaceholder")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="task-card__grid">
          <label className="stacked-field">
            <span>{t("filters.period")}</span>
            <select
              aria-label={t("filters.period")}
              value={period}
              onChange={(event) => handlePeriodChange(event.target.value as JournalPeriodPreset)}
            >
              <option value="recent">{t("filters.recent")}</option>
              <option value="thisWeek">{t("filters.thisWeek")}</option>
              <option value="lastWeek">{t("filters.lastWeek")}</option>
              <option value="thisMonth">{t("filters.thisMonth")}</option>
              <option value="lastMonth">{t("filters.lastMonth")}</option>
              <option value="custom">{t("filters.custom")}</option>
            </select>
          </label>
          {period === "custom" ? (
            <>
              <label className="stacked-field">
                <span>{t("filters.startDate")}</span>
                <input
                  aria-label={t("filters.startDate")}
                  type="date"
                  value={customStartDate}
                  onChange={(event) => setCustomStartDate(event.target.value)}
                />
              </label>
              <label className="stacked-field">
                <span>{t("filters.endDate")}</span>
                <input
                  aria-label={t("filters.endDate")}
                  type="date"
                  value={customEndDate}
                  onChange={(event) => setCustomEndDate(event.target.value)}
                />
              </label>
            </>
          ) : null}
          <label className="stacked-field">
            <span>{t("filters.kind")}</span>
            <select
              aria-label={t("filters.kind")}
              value={kind}
              onChange={(event) => setKind(event.target.value as JournalKindFilter)}
            >
              <option value="all">{t("filters.all")}</option>
              <option value="daily">{t("filters.daily")}</option>
              <option value="weekly">{t("filters.weekly")}</option>
              <option value="monthly">{t("filters.monthly")}</option>
            </select>
          </label>
          <label className="stacked-field">
            <span>{t("filters.sort")}</span>
            <select
              aria-label={t("filters.sort")}
              value={sort}
              onChange={(event) => setSort(event.target.value as JournalSortOrder)}
            >
              <option value="newerFirst">{t("filters.newerFirst")}</option>
              <option value="olderFirst">{t("filters.olderFirst")}</option>
            </select>
          </label>
        </div>
      </SectionCard>

      <SectionCard title={t("list.title")} subtitle={t("list.subtitle", { count: shown.length })}>
        {loading ? (
          <PageLoading inline label={t("loading")} />
        ) : shown.length === 0 ? (
          <p className="empty-copy">
            {searching
              ? t("list.noMatch")
              : period === "custom" && !range
                ? t("list.incompleteCustom")
                : t("list.empty")}
          </p>
        ) : (
          <div className="journal-feed">
            {shown.map((item) => {
              const periodText = periodLabel(item);
              const periodHeadingId = `journal-period-${item.kind}-${item.id}`;
              return (
                <article
                  key={`${item.kind}-${item.id}`}
                  className="journal-feed-card"
                  aria-labelledby={periodHeadingId}
                >
                  <header className="journal-feed-card__header">
                    <div className="journal-feed-card__meta">
                      <span className="tag-chip tag-chip--active">{t(`card.${item.kind}`)}</span>
                      <strong id={periodHeadingId}>{periodText}</strong>
                    </div>
                    <Link
                      className="button"
                      to={item.href}
                      aria-label={t("card.openPeriod", { period: periodText })}
                    >
                      {t("card.open")}
                    </Link>
                  </header>
                  {item.fields.map((field) => (
                    <div key={field.key} className="stacked-field">
                      <span>{fieldLabel(item.kind, field.key)}</span>
                      <p className="journal-feed-card__text">{field.text}</p>
                    </div>
                  ))}
                </article>
              );
            })}
          </div>
        )}
      </SectionCard>
    </div>
  );
};
