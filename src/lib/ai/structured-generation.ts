import type {
  AiMessage,
  AiProposal,
  AiSurface,
  AppSettings,
  CoachPulseStance,
} from "../../domain/types";
import { t } from "../../i18n";
import { createEntityId } from "../gtd/shared";
import type { AppRepository } from "../storage/repository";
import type { AiProvider, AiStructuredRequest, AiUsage } from "./provider";
import { aiModelLabel, aiPauseNotice, isAiConfigured, isAiPlanLimit } from "./gateway";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };
export type SurfaceSource = "ai" | "cache" | "fallback" | "local";
export interface StructuredSurfaceResult<T> {
  message: AiMessage | null;
  response: T;
  proposals: AiProposal[];
  source: SurfaceSource;
  warning?: string;
  /** An automatic call waiting for a plan limit to reset: nothing was stored, so it is retried. */
  held?: boolean;
}
type PersistedSurfaceResult<T> = StructuredSurfaceResult<T> & { message: AiMessage };

/**
 * Attempts at the same moment must not pile up drafts. A failed one is never read back from cache,
 * so any later attempt for that moment replaces its drafts. A local one is, so only an attempt on
 * the same input does.
 */
export const retireReplacedDrafts = async (
  repository: AppRepository,
  { id, surface, scopeKey, inputHash }: AiMessage,
): Promise<void> => {
  // All of them, not the latest: two attempts can share a timestamp.
  for (const earlier of await repository.listAiMessages(surface)) {
    const replaced =
      earlier.status === "fallback" || (earlier.status !== "ok" && earlier.inputHash === inputHash);
    if (earlier.id !== id && earlier.scopeKey === scopeKey && replaced) {
      await repository.clearPendingAiProposals(earlier.id);
    }
  }
};

export const sumUsage = (a: AiUsage, b: AiUsage): AiUsage => ({
  tokensPrompt: a.tokensPrompt + b.tokensPrompt,
  tokensCompletion: a.tokensCompletion + b.tokensCompletion,
  latencyMs: a.latencyMs + b.latencyMs,
});

export const sourceFromStatus = (
  status: AiMessage["status"],
  { cached = false }: { cached?: boolean } = {},
): SurfaceSource =>
  status === "ok" ? (cached ? "cache" : "ai") : status === "fallback" ? "fallback" : "local";

interface StructuredSurfaceOptions<T> {
  repository: AppRepository;
  ensureAuthorized?: () => Promise<void>;
  provider: AiProvider;
  settings: AppSettings;
  surface: AiSurface;
  scopeKey: string;
  kind: string;
  stance?: CoachPulseStance | null;
  deltaClass?: AiMessage["deltaClass"];
  promptVersion: string;
  inputHash: string;
  createdAt: string;
  request: (repairHint?: string) => AiStructuredRequest;
  parse: (text: string) => ParseResult<T>;
  localFallback: T;
  toBodyText: (response: T) => string;
  buildProposals?: (messageId: string, response: T, createdAt: string) => AiProposal[];
  cachedResult?: (message: AiMessage) => Promise<{ response: T; proposals: AiProposal[] } | null>;
  bypassCache?: boolean;
  /** Pastor is date-sticky via its loader; coach only reuses successful AI episodes. */
  cachePolicy?: "configured" | "ok-only" | "none";
  shouldCallProvider?: boolean;
  /** Nobody clicked: the call waits while a plan limit holds, and nothing is stored meanwhile. */
  automatic?: boolean;
  localStatus?: "skipped" | "local";
  persistLocal?: boolean;
  persistFallback?: boolean;
  /** Pastor stores the validated body; other surfaces retain the provider's raw JSON. */
  serializeResponse?: (response: T, rawText: string) => string;
  model?: string;
  /** Runs on persisted and cached outcomes, but not ephemeral local paint. */
  finalize?: () => Promise<void>;
}

export function runStructuredSurface<T>(
  options: StructuredSurfaceOptions<T> & { persistFallback?: true },
): Promise<PersistedSurfaceResult<T>>;
export function runStructuredSurface<T>(
  options: StructuredSurfaceOptions<T>,
): Promise<StructuredSurfaceResult<T>>;
export async function runStructuredSurface<T>(
  options: StructuredSurfaceOptions<T>,
): Promise<StructuredSurfaceResult<T>> {
  const {
    repository,
    provider,
    settings,
    surface,
    scopeKey,
    inputHash,
    localFallback,
    parse,
    toBodyText,
    request,
    cachePolicy = "configured",
    bypassCache = false,
  } = options;
  const aiConfigured = isAiConfigured(settings);
  if (!bypassCache && cachePolicy !== "none") {
    const message =
      aiConfigured || cachePolicy === "ok-only"
        ? await repository.getAiMessage(surface, scopeKey, inputHash)
        : await repository.getAiMessageRecord(surface, scopeKey, inputHash);
    if (message && (aiConfigured || cachePolicy === "ok-only" || message.status === "skipped")) {
      const cached = options.cachedResult
        ? await options.cachedResult(message)
        : await (async () => {
            if (!message.bodyJson) return null;
            const parsed = parse(message.bodyJson);
            return parsed.ok
              ? { response: parsed.value, proposals: await repository.listAiProposals(message.id) }
              : null;
          })();
      if (cached) {
        await options.ensureAuthorized?.();
        await options.finalize?.();
        // Only a saved model answer is "en cache": a saved local or fallback one stays that.
        return { message, ...cached, source: sourceFromStatus(message.status, { cached: true }) };
      }
    }
  }

  const baseMessage = (): AiMessage => ({
    // ai_messages is append-only: every attempt needs its own primary key, even for a known hash.
    id: createEntityId("ai-message"),
    surface,
    scopeKey,
    stance: options.stance ?? null,
    kind: options.kind,
    inputHash,
    promptVersion: options.promptVersion,
    model: options.model ?? aiModelLabel(settings, surface),
    status: "ok",
    bodyJson: JSON.stringify(localFallback),
    bodyText: toBodyText(localFallback),
    deltaClass: options.deltaClass ?? null,
    notified: false,
    tokensPrompt: null,
    tokensCompletion: null,
    latencyMs: null,
    createdAt: options.createdAt,
  });
  const persist = async (message: AiMessage, response: T): Promise<PersistedSurfaceResult<T>> => {
    let proposals = options.buildProposals?.(message.id, response, message.createdAt) ?? [];
    await options.ensureAuthorized?.();
    if (options.buildProposals) {
      // A failure adds no drafts beside a success on the same input.
      if (
        message.status !== "ok" &&
        (await repository.getAiMessage(surface, scopeKey, inputHash))
      ) {
        proposals = [];
      }
      await options.ensureAuthorized?.();
    }
    const saved = await repository.saveCoachPulseEpisode(message, proposals);
    // After the save: a write that fails leaves the earlier drafts in place.
    if (options.buildProposals) {
      await options.ensureAuthorized?.();
      await retireReplacedDrafts(repository, saved.message);
    }
    await options.ensureAuthorized?.();
    await options.finalize?.();
    return {
      message: saved.message,
      response,
      proposals: saved.proposals,
      source: sourceFromStatus(message.status),
    };
  };
  const wouldCall = options.shouldCallProvider ?? aiConfigured;
  // Storing a held call would mark its slot or day as done, so it is only shown.
  const heldResult = (warning: string): StructuredSurfaceResult<T> => ({
    message: { ...baseMessage(), status: "skipped", model: "local" },
    response: localFallback,
    proposals: [],
    source: "local",
    warning,
    held: true,
  });
  const pausedNotice = wouldCall && options.automatic ? aiPauseNotice(settings) : null;
  if (pausedNotice) return heldResult(pausedNotice);
  if (!wouldCall) {
    const message = { ...baseMessage(), status: options.localStatus ?? "skipped", model: "local" };
    return options.persistLocal === false
      ? { message, response: localFallback, proposals: [], source: "local" }
      : persist(message, localFallback);
  }

  try {
    await options.ensureAuthorized?.();
    const first = await provider.generateStructured(request());
    let parsed = parse(first.text);
    let finalText = first.text;
    let usage = first.usage;
    let model = first.model;
    if (!parsed.ok) {
      await options.ensureAuthorized?.();
      const repair = await provider.generateStructured(request(parsed.error));
      parsed = parse(repair.text);
      finalText = repair.text;
      usage = sumUsage(usage, repair.usage);
      model = repair.model;
    }
    if (!parsed.ok) {
      if (options.persistFallback === false)
        return {
          message: null,
          response: localFallback,
          proposals: [],
          source: "fallback",
          warning: parsed.error,
        };
      const result = await persist(
        {
          ...baseMessage(),
          status: "fallback",
          model,
          tokensPrompt: usage.tokensPrompt,
          tokensCompletion: usage.tokensCompletion,
          latencyMs: usage.latencyMs,
        },
        localFallback,
      );
      return { ...result, warning: parsed.error };
    }
    return await persist(
      {
        ...baseMessage(),
        model,
        bodyJson: options.serializeResponse?.(parsed.value, finalText) ?? finalText,
        bodyText: toBodyText(parsed.value),
        tokensPrompt: usage.tokensPrompt,
        tokensCompletion: usage.tokensCompletion,
        latencyMs: usage.latencyMs,
      },
      parsed.value,
    );
  } catch (error) {
    await options.ensureAuthorized?.();
    const warning =
      error instanceof Error ? error.message : t("aiGenerationFailed", { ns: "common" });
    if (options.automatic && isAiPlanLimit(error)) return heldResult(warning);
    if (options.persistFallback === false)
      return { message: null, response: localFallback, proposals: [], source: "fallback", warning };
    // Preserve the original policy: exceptions record no usage and the configured model,
    // even if a first response arrived before a repair or persistence failure.
    const result = await persist({ ...baseMessage(), status: "fallback" }, localFallback);
    return { ...result, warning };
  }
}
