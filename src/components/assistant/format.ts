import type { TFunction } from "i18next";
import type { AssistantData } from "../../app/use-assistant-inbox";
import type { ShownField } from "../../domain/assistant/describe";
import { formatDateMedium } from "../../lib/date";
import { formatTimestamp } from "../../lib/format";
import { bucketLabelKeys } from "../../lib/gtd/labels";
import type { Task } from "../../domain/types";

type Lookups = Pick<AssistantData, "projects" | "contexts">;

/** One stored value, as you would read it. Plain text only: it may come from a model. */
export const formatValue = (
  t: TFunction<"assistant">,
  tGtd: TFunction<"gtd">,
  lookups: Lookups,
  field: ShownField | string,
  value: unknown,
): string => {
  if (value === null || value === undefined || value === "") return t("value.none");
  if (Array.isArray(value)) {
    return value.length === 0
      ? t("value.none")
      : value.map((id) => lookups.contexts.get(String(id))?.name ?? String(id)).join(", ");
  }
  const text = String(value);
  switch (field) {
    case "bucket": {
      const key = bucketLabelKeys[text as Task["bucket"]];
      return key ? tGtd(key) : text;
    }
    case "status":
      return t(`value.status.${text as "active" | "completed" | "cancelled"}`, {
        defaultValue: text,
      });
    case "projectId":
      return lookups.projects.get(text)?.title ?? t("value.unknownProject");
    case "scheduledFor":
      return formatTimestamp(text);
    case "deadline":
    case "followUpOn":
      return formatDateMedium(text);
    default:
      return text;
  }
};
