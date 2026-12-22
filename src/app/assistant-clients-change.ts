/** Told when a client or its token changed, so the listener restarts with the new list. */
type Listener = () => void;

const listeners = new Set<Listener>();

export const subscribeAssistantClientsChange = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const notifyAssistantClientsChange = (): void => {
  for (const listener of [...listeners]) listener();
};
