import { useMemo } from "react";
import { createSerialQueue } from "../lib/serial-queue";

interface SaveState<V> {
  value: V;
  /** The version last read or written: a save can send only what changed since. */
  base?: V;
  version: number;
  savedVersion: number;
  inFlight: number;
  queue: ReturnType<typeof createSerialQueue>;
  lastSave?: Promise<void>;
}

/** A separate queue per key, reading the latest snapshot when each write starts. */
export const createLatestValueSaver = <K, V>(save: (value: V, base?: V) => Promise<void>) => {
  const states = new Map<K, SaveState<V>>();
  const remember = (key: K, value: V): V => {
    const state = states.get(key);
    if (state) {
      state.value = value;
      state.version += 1;
    } else {
      states.set(key, {
        value,
        version: 1,
        savedVersion: 0,
        inFlight: 0,
        queue: createSerialQueue(),
      });
    }
    return value;
  };
  const version = (key: K): number => states.get(key)?.version ?? 0;
  const markSaved = (key: K, savedVersion: number): void => {
    const state = states.get(key);
    if (state) state.savedVersion = Math.max(state.savedVersion, savedVersion);
  };
  /** `base` differs from `value` when the shown value carries something not stored yet. */
  const hydrate = (key: K, value: V, base: V = value): void => {
    remember(key, value);
    markSaved(key, version(key));
    const state = states.get(key);
    if (state) state.base = base;
  };
  /** Records a write of some fields made outside `save`, so it is not sent again as a change. */
  const rebase = (key: K, update: (base: V) => V): void => {
    const state = states.get(key);
    if (state?.base !== undefined) state.base = update(state.base);
  };
  const write = async (key: K, value: V): Promise<void> => {
    const state = states.get(key);
    const writtenVersion = version(key);
    await save(value, state?.base);
    if (state) state.base = value;
    markSaved(key, writtenVersion);
  };
  /** Writes what a failed save left behind. Only call it from inside `run`. */
  const flush = async (key: K): Promise<void> => {
    const state = states.get(key);
    if (state && state.version > state.savedVersion) await write(key, state.value);
  };
  const run = <R>(key: K, work: (value: V) => Promise<R>, propagateFailure = false): Promise<R> => {
    const state = states.get(key);
    if (!state) throw new Error("No snapshot for queued operation");
    state.inFlight += 1;
    const result = state.queue
      .run(() => work(state.value))
      .finally(() => {
        state.inFlight -= 1;
      });
    state.lastSave = propagateFailure
      ? result.then(() => undefined)
      : result.then(
          () => undefined,
          () => undefined,
        );
    // The caller owns the returned rejection; retain it for settled() without an
    // unhandled rejection from this tracking promise.
    void state.lastSave.catch(() => undefined);
    return result;
  };
  const set = (key: K, value: V): Promise<void> => {
    remember(key, value);
    return run(key, (snapshot) => write(key, snapshot), true);
  };
  const settled = async (key: K): Promise<void> => {
    let pending = states.get(key)?.lastSave;
    while (pending) {
      await pending;
      const latest = states.get(key)?.lastSave;
      if (pending === latest) return;
      pending = latest;
    }
  };
  const isDirty = (key: K): boolean => {
    const state = states.get(key);
    return Boolean(state && (state.inFlight > 0 || state.version > state.savedVersion));
  };
  return {
    set,
    run,
    get: (key: K): V | undefined => states.get(key)?.value,
    isDirty,
    settled,
    remember,
    hydrate,
    rebase,
    flush,
    version,
    markSaved,
  };
};

/** Pass a stable save callback; changing it starts a new repository's saver. */
export const useLatestValueSaver = <K, V>(save: (value: V, base?: V) => Promise<void>) =>
  useMemo(() => createLatestValueSaver<K, V>(save), [save]);
