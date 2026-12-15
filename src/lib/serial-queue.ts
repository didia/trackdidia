export interface SerialQueueOptions {
  watchdogTimeoutMs?: number;
  watchdogMessage?: string;
}

/** Ordered work with per-call errors; a failure never poisons later calls. */
export const createSerialQueue = (options: SerialQueueOptions = {}) => {
  let tail: Promise<void> = Promise.resolve();

  /** `watchdog` overrides the queue's own deadline and message for this call only. */
  const run = <T>(work: () => Promise<T>, watchdog: SerialQueueOptions = options): Promise<T> => {
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const execute = () => {
      started = true;
      clearTimeout(timer);
      return work();
    };
    const result = tail.then(execute);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    if (watchdog.watchdogTimeoutMs === undefined) return result;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        if (!started)
          reject(
            new Error(
              watchdog.watchdogMessage ??
                "SerialQueue: operation did not start before the watchdog deadline",
            ),
          );
      }, watchdog.watchdogTimeoutMs);
    });
    return Promise.race([result, deadline]);
  };

  const idle = async (): Promise<void> => {
    let pending: Promise<void>;
    do {
      pending = tail;
      await pending;
    } while (pending !== tail);
  };

  return { run, idle };
};
