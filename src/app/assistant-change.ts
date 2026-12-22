/** Told when a proposal was decided or a change undone, so counts and lists reload. */
type Listener = () => void;

const listeners = new Set<Listener>();

export const subscribeAssistantChange = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const notifyAssistantChange = (): void => {
  for (const listener of [...listeners]) listener();
};
