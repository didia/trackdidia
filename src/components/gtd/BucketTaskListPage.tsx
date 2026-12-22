import { getTodayDate, toLocalDateString } from "../../lib/date";
import { daysBetweenLocalDates } from "../../lib/gtd/next-action-age";
import { useMemo, useState } from "react";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";
import { useGtdWorkspace } from "../../app/use-gtd";
import { useTaskSelection } from "../../app/use-task-selection";
import type { Task } from "../../domain/types";
import { effectiveTaskContextIds } from "../../lib/gtd/engine";
import { BulkTaskToolbar } from "../BulkTaskToolbar";
import { PageHeader } from "../PageHeader";
import { QuickAddForm } from "../QuickAddForm";
import { ContextFilterChips } from "../ContextFilterChips";
import { SectionCard } from "../SectionCard";
import { SomedayPass } from "./SomedayPass";
import { ClarifyInbox } from "./ClarifyInbox";
import { GtdTaskList } from "./GtdTaskList";
import { PageLoading } from "../PageLoading";

type BucketI18nPrefix = "waiting" | "someday" | "references" | "inbox";

type BucketTaskListPageProps = {
  bucket: Task["bucket"];
  i18nPrefix: BucketI18nPrefix;
  /** Show the quick-add card. */
  quickAdd?: boolean;
  /** Show the context filter card. */
  contextFilter?: boolean;
  /** Render at most this many tasks at a time, with a "load more" button. */
  pageSize?: number;
};

type GtdKey = ParseKeys<"gtd">;

type BucketLabels = {
  hero: { eyebrow: GtdKey; title: GtdKey; copy: GtdKey };
  add?: { placeholder: GtdKey; button: GtdKey };
  filters?: { all: GtdKey };
  list: { title: GtdKey; subtitle: GtdKey };
  loading: GtdKey;
  empty: GtdKey;
  loadMore?: GtdKey;
};

/** i18n keys per bucket page (inbox names its add/list sections differently). */
const LABELS: Record<BucketI18nPrefix, BucketLabels> = {
  waiting: {
    hero: {
      eyebrow: "waiting.hero.eyebrow",
      title: "waiting.hero.title",
      copy: "waiting.hero.copy",
    },
    add: {
      placeholder: "waiting.add.placeholder",
      button: "waiting.add.button",
    },
    filters: {
      all: "waiting.filters.all",
    },
    list: { title: "waiting.list.title", subtitle: "waiting.list.subtitle" },
    loading: "waiting.loading",
    empty: "waiting.empty",
  },
  someday: {
    hero: {
      eyebrow: "someday.hero.eyebrow",
      title: "someday.hero.title",
      copy: "someday.hero.copy",
    },
    add: {
      placeholder: "someday.add.placeholder",
      button: "someday.add.button",
    },
    filters: {
      all: "someday.filters.all",
    },
    list: { title: "someday.list.title", subtitle: "someday.list.subtitle" },
    loading: "someday.loading",
    empty: "someday.empty",
  },
  references: {
    hero: {
      eyebrow: "references.hero.eyebrow",
      title: "references.hero.title",
      copy: "references.hero.copy",
    },
    list: { title: "references.list.title", subtitle: "references.list.subtitle" },
    loading: "references.loading",
    empty: "references.empty",
  },
  inbox: {
    hero: { eyebrow: "inbox.hero.eyebrow", title: "inbox.hero.title", copy: "inbox.hero.copy" },
    add: {
      placeholder: "inbox.capture.placeholder",
      button: "inbox.capture.add",
    },
    list: { title: "inbox.clarify.title", subtitle: "inbox.clarify.subtitle" },
    loading: "inbox.loading",
    empty: "inbox.empty",
    loadMore: "inbox.loadMore",
  },
};

export const BucketTaskListPage = ({
  bucket,
  i18nPrefix,
  quickAdd = false,
  contextFilter = false,
  pageSize,
}: BucketTaskListPageProps) => {
  const { t } = useTranslation("gtd");
  const workspace = useGtdWorkspace();
  const {
    tasks,
    projects,
    contexts,
    loading,
    createTask,
    completeTasks,
    cancelTasks,
    moveTasksToBucket,
  } = workspace;
  const [selectedContextId, setSelectedContextId] = useState("all");
  const [title, setTitle] = useState("");
  const [clarifying, setClarifying] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [visibleCount, setVisibleCount] = useState(pageSize ?? 0);

  const bucketTasks = useMemo(() => {
    const base = tasks.filter((task) => task.bucket === bucket);
    if (!contextFilter || selectedContextId === "all") {
      return base;
    }

    return base.filter((task) =>
      effectiveTaskContextIds(task, projects).includes(selectedContextId),
    );
  }, [bucket, contextFilter, projects, selectedContextId, tasks]);

  const visibleTasks = pageSize ? bucketTasks.slice(0, visibleCount) : bucketTasks;
  const selection = useTaskSelection(visibleTasks.map((task) => task.id));
  const labels = LABELS[i18nPrefix];
  // How long each item has been waited for, counted from the day it was noted.
  const ages = useMemo(
    () =>
      bucket === "waiting_for"
        ? new Map(
            bucketTasks.map((task) => [
              task.id,
              daysBetweenLocalDates(toLocalDateString(task.createdAt), getTodayDate()),
            ]),
          )
        : undefined,
    [bucket, bucketTasks],
  );

  return (
    <div className="page">
      <PageHeader
        eyebrow={t(labels.hero.eyebrow)}
        title={t(labels.hero.title)}
        copy={t(labels.hero.copy)}
      />

      {bucket === "inbox" && clarifying ? (
        <SectionCard title={t("clarify.start")}>
          <ClarifyInbox
            tasks={bucketTasks}
            workspace={workspace}
            onClose={() => setClarifying(false)}
          />
        </SectionCard>
      ) : bucket === "inbox" && bucketTasks.length > 0 ? (
        <div className="form-actions">
          <button
            className="button button--primary"
            type="button"
            onClick={() => setClarifying(true)}
          >
            {t("clarify.start")}
          </button>
        </div>
      ) : null}

      {bucket === "someday_maybe" && sorting ? (
        <SectionCard title={t("someday.pass.start")}>
          <SomedayPass
            tasks={bucketTasks}
            onActivate={(taskId) => moveTasksToBucket([taskId], "next_action")}
            onDrop={(taskId) => cancelTasks([taskId])}
            onClose={() => setSorting(false)}
          />
        </SectionCard>
      ) : bucket === "someday_maybe" && bucketTasks.length > 0 ? (
        <div className="form-actions">
          <button className="button" type="button" onClick={() => setSorting(true)}>
            {t("someday.pass.start")}
          </button>
        </div>
      ) : null}

      {(quickAdd && labels.add) || (contextFilter && labels.filters) ? (
        <div className="list-toolbar">
          {quickAdd && labels.add ? (
            <QuickAddForm
              value={title}
              onChange={setTitle}
              placeholder={t(labels.add.placeholder)}
              buttonLabel={t(labels.add.button)}
              onSubmit={async () => {
                await createTask({ title, bucket });
                setTitle("");
              }}
            />
          ) : null}

          {contextFilter && labels.filters ? (
            <ContextFilterChips
              contexts={contexts}
              value={selectedContextId}
              onChange={setSelectedContextId}
              allLabel={t(labels.filters.all)}
            />
          ) : null}
        </div>
      ) : null}

      <SectionCard
        title={t(labels.list.title)}
        subtitle={t(labels.list.subtitle, { count: bucketTasks.length })}
      >
        <BulkTaskToolbar
          selectedCount={selection.selectedCount}
          totalCount={visibleTasks.length}
          allSelected={selection.allSelected}
          onToggleAll={selection.toggleAll}
          onClear={selection.clearSelection}
          onComplete={async () => {
            await completeTasks(selection.selectedTaskIds);
            selection.clearSelection();
          }}
          onRemove={async () => {
            await cancelTasks(selection.selectedTaskIds);
            selection.clearSelection();
          }}
          onMove={async (target) => {
            const result = await moveTasksToBucket(selection.selectedTaskIds, target);
            selection.clearSelection();
            return result;
          }}
        />

        {loading ? (
          <PageLoading inline label={t(labels.loading)} />
        ) : bucketTasks.length === 0 ? (
          <p className="empty-copy">{t(labels.empty)}</p>
        ) : (
          <GtdTaskList
            tasks={visibleTasks}
            workspace={workspace}
            selection={selection}
            showBucket={false}
            showNotes={bucket === "reference"}
            nextActionAgeDays={ages}
          />
        )}

        {pageSize && labels.loadMore && bucketTasks.length > visibleCount ? (
          <div className="form-actions">
            <button
              className="button"
              type="button"
              onClick={() => setVisibleCount((current) => current + pageSize)}
            >
              {t(labels.loadMore)}
            </button>
          </div>
        ) : null}
      </SectionCard>
    </div>
  );
};
