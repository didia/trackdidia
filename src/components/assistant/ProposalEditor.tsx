import { useState } from "react";
import { useTranslation } from "react-i18next";
import { applyTaskChanges } from "../../domain/assistant/requests";
import type { AssistantRequest, AssistantTaskFields } from "../../domain/assistant/types";
import type { Task } from "../../domain/types";
import {
  buildIsoFromLocalDateAndTime,
  toLocalDateInputValue,
  toLocalTimeInputValue,
} from "../../lib/date";
import { allTaskBuckets, bucketLabelKeys } from "../../lib/gtd/labels";

/** The one text of a draft, an objective or a memory. */
const textOf = (request: AssistantRequest): string | null =>
  request.type === "draft_note"
    ? request.text
    : request.type === "draft_follow_up"
      ? request.message
      : request.type === "add_weekly_objective"
        ? request.title
        : request.type === "add_memory"
          ? request.statement
          : null;

const withText = (request: AssistantRequest, text: string): AssistantRequest =>
  request.type === "draft_note"
    ? { ...request, text }
    : request.type === "draft_follow_up"
      ? { ...request, message: text }
      : request.type === "add_weekly_objective"
        ? { ...request, title: text }
        : request.type === "add_memory"
          ? { ...request, statement: text }
          : request;

/** A new or edited task, a new project and a proposed text have something to adjust. */
export const canEditRequest = (request: AssistantRequest): boolean =>
  request.type === "add_task" ||
  request.type === "update_task" ||
  request.type === "create_project" ||
  textOf(request) !== null;

interface ProposalEditorProps {
  request: AssistantRequest;
  current: Task | null;
  busy: boolean;
  /** `openedAt` is the version of the task the form was filled from. */
  onSubmit: (request: AssistantRequest, openedAt: string | undefined) => void;
  onCancel: () => void;
}

const TextEditor = ({ request, busy, onSubmit, onCancel }: ProposalEditorProps) => {
  const { t } = useTranslation("assistant");
  const [text, setText] = useState(textOf(request) ?? "");
  return (
    <form
      className="assistant-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(withText(request, text.trim()), undefined);
      }}
    >
      <label>
        <span>{t("field.text")}</span>
        <textarea
          value={text}
          rows={4}
          required
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div className="form-actions">
        <button className="button button--primary" type="submit" disabled={busy}>
          {t("editor.accept")}
        </button>
        <button className="button" type="button" onClick={onCancel}>
          {t("editor.cancel")}
        </button>
      </div>
    </form>
  );
};

/** "Modifier": the same kind of change, with your values. */
export const ProposalEditor = (props: ProposalEditorProps) =>
  textOf(props.request) === null ? <TaskEditor {...props} /> : <TextEditor {...props} />;

const TaskEditor = ({ request, current, busy, onSubmit, onCancel }: ProposalEditorProps) => {
  const { t } = useTranslation("assistant");
  const { t: tGtd } = useTranslation("gtd");
  // Frozen at opening: a reload under the form must not make untouched fields look edited.
  const [{ proposed, openedAt }] = useState(() => {
    const values: Partial<AssistantTaskFields> & { title?: string } =
      request.type === "add_task"
        ? request.task
        : request.type === "create_project"
          ? request.project
          : request.type === "update_task" && current
            ? applyTaskChanges(current, request.changes)
            : {};
    return { proposed: values, openedAt: current?.updatedAt };
  });

  const [title, setTitle] = useState(proposed.title ?? "");
  const [bucket, setBucket] = useState(proposed.bucket ?? "inbox");
  const [deadline, setDeadline] = useState(proposed.deadline ?? "");
  const [scheduledDate, setScheduledDate] = useState(
    proposed.scheduledFor ? toLocalDateInputValue(proposed.scheduledFor) : "",
  );
  const [notes, setNotes] = useState(proposed.notes ?? "");
  const isProject = request.type === "create_project";

  const scheduledFor = (): string | null => {
    if (!scheduledDate) return null;
    const time = proposed.scheduledFor ? toLocalTimeInputValue(proposed.scheduledFor) : "09:00";
    return buildIsoFromLocalDateAndTime(scheduledDate, time);
  };

  /** Only what you touched replaces what was proposed. */
  const edited = (): AssistantRequest => {
    const changes: Partial<AssistantTaskFields> = {};
    if (title.trim() !== (proposed.title ?? "")) changes.title = title.trim();
    if (notes !== (proposed.notes ?? "")) changes.notes = notes;
    if (!isProject) {
      if (bucket !== (proposed.bucket ?? "inbox")) changes.bucket = bucket;
      if (deadline !== (proposed.deadline ?? "")) changes.deadline = deadline || null;
      const before = proposed.scheduledFor ? toLocalDateInputValue(proposed.scheduledFor) : "";
      if (scheduledDate !== before) changes.scheduledFor = scheduledFor();
    }
    switch (request.type) {
      case "add_task":
        return { ...request, task: { ...request.task, ...changes } };
      case "create_project":
        return { ...request, project: { ...request.project, ...changes } };
      case "update_task":
        return { ...request, changes: { ...request.changes, ...changes } };
      default:
        return request;
    }
  };

  return (
    <form
      className="assistant-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(edited(), openedAt);
      }}
    >
      <label>
        <span>{t("field.title")}</span>
        <input value={title} onChange={(event) => setTitle(event.target.value)} required />
      </label>
      {isProject ? null : (
        <>
          <label>
            <span>{t("field.bucket")}</span>
            <select
              value={bucket}
              onChange={(event) => setBucket(event.target.value as Task["bucket"])}
            >
              {allTaskBuckets.map((value) => (
                <option key={value} value={value}>
                  {tGtd(bucketLabelKeys[value])}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("field.scheduledFor")}</span>
            <input
              type="date"
              value={scheduledDate}
              onChange={(event) => setScheduledDate(event.target.value)}
            />
          </label>
          <label>
            <span>{t("field.deadline")}</span>
            <input
              type="date"
              value={deadline}
              onChange={(event) => setDeadline(event.target.value)}
            />
          </label>
        </>
      )}
      <label>
        <span>{t("field.notes")}</span>
        <textarea value={notes} rows={3} onChange={(event) => setNotes(event.target.value)} />
      </label>
      <div className="form-actions">
        <button className="button button--primary" type="submit" disabled={busy}>
          {t("editor.accept")}
        </button>
        <button className="button" type="button" onClick={onCancel}>
          {t("editor.cancel")}
        </button>
      </div>
    </form>
  );
};
