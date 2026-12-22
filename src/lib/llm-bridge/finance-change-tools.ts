/**
 * Changing the household budget. Every change goes through the journal, which decides what applies
 * and what waits for you. Accounts, balances, imports and deletions have no tool at all.
 */
import { MAX_SPLITS, RECURRING_CADENCES } from "../../domain/assistant/finance-requests";
import { MAX_CHANGES_PER_CALL } from "../../domain/assistant/limits";
import type { AssistantFinanceRequest } from "../../domain/assistant/types";
import type { FinanceRecurringCadence } from "../../domain/finance";
import type { AppRepository } from "../storage/repository";
import {
  type Args,
  type BridgeAccess,
  type BridgeTool,
  optionalString,
  textResult,
} from "./common";
import { boundedKey, refusalText, runWriter } from "./runs";

const CHANGE_TYPES = [
  "categorize",
  "assign_budget",
  "cover_overspending",
  "propose_rule",
  "propose_split",
  "propose_transfer",
  "propose_recurring",
] as const;
type ChangeType = (typeof CHANGE_TYPES)[number];

const FIELDS: Record<ChangeType, readonly string[]> = {
  categorize: ["transactionId", "categoryId"],
  assign_budget: ["month", "categoryId", "assignedMinor"],
  cover_overspending: ["month", "fromCategoryId", "toCategoryId"],
  propose_rule: ["merchant", "categoryId"],
  propose_split: ["transactionId", "splits"],
  propose_transfer: ["transactionId", "otherTransactionId"],
  propose_recurring: ["transactionId", "cadence"],
};

const string = { type: "string" };

export const FINANCE_CHANGE_TOOLS: BridgeTool[] = [
  {
    name: "change_finance",
    requires: { scope: "finance", section: "finance_transactions" },
    description:
      `Make up to ${MAX_CHANGES_PER_CALL} budget changes. Each succeeds or fails alone and its ` +
      "status says whether it was applied or only proposed to the user: never claim a proposed " +
      "one was done. Ids come from get_finance and list_finance_transactions; amounts are whole " +
      "minor units, like their 'minor' figures. assign_budget gives the full new amount of an " +
      "envelope, not a difference. No investment, tax or credit advice. Ask before calling.",
    inputSchema: {
      type: "object",
      properties: {
        runId: string,
        changes: {
          type: "array",
          minItems: 1,
          maxItems: MAX_CHANGES_PER_CALL,
          items: {
            type: "object",
            properties: {
              idempotencyKey: {
                type: "string",
                description:
                  "Yours, unique across runs: send it again only to retry this same change.",
              },
              reason: { type: "string", description: "One line, shown to the user." },
              change: {
                type: "object",
                description:
                  "categorize: transactionId, categoryId. assign_budget: month, categoryId, " +
                  "assignedMinor. cover_overspending: month, fromCategoryId (gives), " +
                  "toCategoryId (overspent). propose_rule: merchant, categoryId. propose_split: " +
                  "transactionId, splits adding up to its amount, same sign. propose_transfer: " +
                  "transactionId, otherTransactionId. propose_recurring: transactionId, cadence.",
                properties: {
                  type: { type: "string", enum: CHANGE_TYPES },
                  transactionId: string,
                  otherTransactionId: string,
                  categoryId: string,
                  fromCategoryId: string,
                  toCategoryId: string,
                  month: { type: "string", description: "YYYY-MM" },
                  assignedMinor: { type: "integer", minimum: 0 },
                  merchant: { type: "string", description: "Text the merchant name contains." },
                  cadence: { type: "string", enum: RECURRING_CADENCES },
                  splits: {
                    type: "array",
                    minItems: 2,
                    maxItems: MAX_SPLITS,
                    items: {
                      type: "object",
                      properties: { amountMinor: { type: "integer" }, categoryId: string },
                      required: ["amountMinor", "categoryId"],
                      additionalProperties: false,
                    },
                  },
                },
                required: ["type"],
                additionalProperties: false,
              },
            },
            required: ["idempotencyKey", "reason", "change"],
            additionalProperties: false,
          },
        },
      },
      required: ["runId", "changes"],
      additionalProperties: false,
    },
  },
];

const requiredString = (args: Args, key: string, max = 300): string => {
  const value = optionalString(args, key, max)?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
};

const requiredInteger = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${name} must be a whole number of minor units`);
  }
  return value;
};

/** The journal request one `change` amounts to. */
const buildRequest = (raw: unknown): AssistantFinanceRequest => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("change must be an object");
  }
  const change = raw as Args;
  const type = change.type as ChangeType;
  if (!CHANGE_TYPES.includes(type)) {
    throw new Error(`change.type must be one of ${CHANGE_TYPES.join(", ")}`);
  }
  const extra = Object.keys(change).find((key) => key !== "type" && !FIELDS[type].includes(key));
  if (extra) throw new Error(`'${type}' does not take ${extra}`);
  switch (type) {
    case "categorize":
      return {
        type: "categorize_transaction",
        transactionId: requiredString(change, "transactionId"),
        categoryId: requiredString(change, "categoryId"),
      };
    case "assign_budget":
      return {
        type: "assign_budget",
        monthKey: requiredString(change, "month", 7),
        categoryId: requiredString(change, "categoryId"),
        assignedMinor: requiredInteger(change.assignedMinor, "assignedMinor"),
      };
    case "cover_overspending":
      return {
        type: "cover_overspending",
        monthKey: requiredString(change, "month", 7),
        fromCategoryId: requiredString(change, "fromCategoryId"),
        toCategoryId: requiredString(change, "toCategoryId"),
      };
    case "propose_rule":
      return {
        type: "add_finance_rule",
        merchant: requiredString(change, "merchant", 100),
        categoryId: requiredString(change, "categoryId"),
      };
    case "propose_split": {
      if (!Array.isArray(change.splits)) throw new Error("splits is required");
      return {
        type: "split_transaction",
        transactionId: requiredString(change, "transactionId"),
        splits: change.splits.map((part) => {
          const item = (typeof part === "object" && part !== null ? part : {}) as Args;
          return {
            amountMinor: requiredInteger(item.amountMinor, "amountMinor"),
            categoryId: requiredString(item, "categoryId"),
          };
        }),
      };
    }
    case "propose_transfer":
      return {
        type: "link_transfer",
        transactionId: requiredString(change, "transactionId"),
        otherTransactionId: requiredString(change, "otherTransactionId"),
      };
    case "propose_recurring":
      return {
        type: "add_recurring_bill",
        transactionId: requiredString(change, "transactionId"),
        cadence: requiredString(change, "cadence", 20) as FinanceRecurringCadence,
      };
  }
};

const changeFinance = async (repository: AppRepository, args: Args, access: BridgeAccess) => {
  const changes = args.changes;
  if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_CHANGES_PER_CALL) {
    throw new Error(`changes must hold 1 to ${MAX_CHANGES_PER_CALL} items`);
  }
  const writer = await runWriter(repository, access, requiredString(args, "runId", 200));
  const outcomes: Record<string, unknown>[] = [];
  let mutated = false;
  for (const [index, raw] of changes.entries()) {
    const item = (typeof raw === "object" && raw !== null ? raw : {}) as Args;
    try {
      const outcome = await writer.submit({
        idempotencyKey: boundedKey(`finance:${requiredString(item, "idempotencyKey", 190)}`),
        reason: requiredString(item, "reason", 2_000),
        request: buildRequest(item.change),
      });
      const result: Record<string, unknown> = { index, status: outcome.status };
      if (outcome.status === "applied" || outcome.status === "proposed") {
        mutated = true;
        result.actionId = outcome.actionId;
        if (outcome.status === "proposed") result.expiresAt = outcome.expiresAt;
      } else if (outcome.status === "duplicate") {
        result.actionId = outcome.actionId;
        result.original = outcome.original.status;
      }
      const reason = refusalText(outcome);
      if (reason) result.reason = reason;
      outcomes.push(result);
    } catch (error) {
      outcomes.push({
        index,
        status: "invalid",
        reason: error instanceof Error ? error.message : "Unexpected error",
      });
    }
  }
  await writer.close();
  return { mutated, result: textResult({ outcomes }) };
};

/** `null` when the name is not one of these tools. */
export const callFinanceChangeTool = (
  repository: AppRepository,
  name: string,
  args: Args,
  access: BridgeAccess,
): Promise<{ result: unknown; mutated: boolean }> | null => {
  if (name !== "change_finance") return null;
  // Listing a tool is not the check: a client may call one it was never shown.
  if (!access.scopes.includes("finance") || !access.sections.includes("finance_transactions")) {
    return Promise.reject(new Error("This client may not change finances."));
  }
  return changeFinance(repository, args, access);
};
