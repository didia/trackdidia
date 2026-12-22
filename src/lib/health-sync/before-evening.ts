/**
 * Health is read again just before the evening is prepared, so it does not work from a morning's
 * partial day. A provider that does not answer never holds the evening back.
 */
export const EVENING_SYNC_LIMIT_MS = 10_000;

/** Waits for `work`, at most `ms`. Never rejects: a failed sync is recorded by the sync itself. */
export const settleWithin = (work: Promise<unknown>, ms = EVENING_SYNC_LIMIT_MS): Promise<void> =>
  new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    const done = () => {
      window.clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });

/** Whether an MCP request opens the run that prepares an evening. */
export const isEveningRunStart = (method: string, params: unknown): boolean => {
  if (method !== "tools/call" || typeof params !== "object" || params === null) return false;
  const { name, arguments: args } = params as { name?: unknown; arguments?: { kind?: unknown } };
  return name === "start_run" && args?.kind === "evening";
};
