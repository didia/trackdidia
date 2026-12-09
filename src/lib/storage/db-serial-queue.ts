import { createSerialQueue } from "../serial-queue";

/** Serializes async work so SQLite writes never overlap on one connection. */

/**
 * How long a queued operation may wait for its turn before we treat the queue as
 * deadlocked. This is a generous ceiling, not a normal-latency check: ordinary
 * queued operations (including several stacked up behind a slow write) start
 * within milliseconds of the slot freeing up. The only realistic way an operation
 * would still be waiting after this long is a reentrant `run()` call made from
 * inside an already-running operation on the same queue, which creates a cycle
 * that can never resolve on its own.
 */
const WATCHDOG_TIMEOUT_MS = 15_000;

/**
 * Ceiling for a read that only queues to stay out of open transactions: it may legitimately sit
 * behind a long import or backup, but a reentrant call must still surface eventually.
 */
const READ_WATCHDOG_TIMEOUT_MS = 5 * 60_000;

export class DbSerialQueue {
  private readonly queue = createSerialQueue({
    watchdogTimeoutMs: WATCHDOG_TIMEOUT_MS,
    watchdogMessage:
      `DbSerialQueue: operation did not start within ${WATCHDOG_TIMEOUT_MS / 1000}s — ` +
      "the queue may be deadlocked by a reentrant call. This is a tail-chained promise " +
      "queue, not a reentrant lock — calling run() from inside an already-running " +
      "operation deadlocks the writer queue. Extract an ...Internal helper that accepts " +
      "the already-open connection instead.",
  });

  run<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation);
  }

  /** Same FIFO slot as `run`, with the longer deadline above. For reads. */
  runBehindWriters<T>(operation: () => Promise<T>): Promise<T> {
    return this.queue.run(operation, {
      watchdogTimeoutMs: READ_WATCHDOG_TIMEOUT_MS,
      watchdogMessage:
        `DbSerialQueue: read did not start within ${READ_WATCHDOG_TIMEOUT_MS / 60_000} min — ` +
        "a write is stuck, or the queue is deadlocked by a reentrant call.",
    });
  }

  idle(): Promise<void> {
    return this.queue.idle();
  }
}
