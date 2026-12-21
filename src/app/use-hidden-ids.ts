import { useCallback, useMemo, useState } from "react";

/** Ids that are out of the interface while a removal waits for its undo window. */
export const useHiddenIds = () => {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());

  const hide = useCallback((id: string) => setIds((current) => new Set(current).add(id)), []);
  const show = useCallback(
    (id: string) =>
      setIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      }),
    [],
  );
  const isHidden = useCallback((id: string) => ids.has(id), [ids]);

  return useMemo(() => ({ hide, show, isHidden }), [hide, show, isHidden]);
};
