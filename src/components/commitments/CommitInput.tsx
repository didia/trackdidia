import { type ComponentPropsWithoutRef, useState } from "react";

type CommitInputProps = Omit<
  ComponentPropsWithoutRef<"input">,
  "value" | "defaultValue" | "onChange" | "onBlur"
> & {
  value: string;
  onCommit: (value: string) => void;
};

/**
 * A field written when it loses focus, and only if you typed in it. Until then it shows what is
 * stored, so a value replaced elsewhere is never written back.
 */
export const CommitInput = ({ value, onCommit, ...props }: CommitInputProps) => {
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <input
      {...props}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (draft === null) return;
        setDraft(null);
        if (draft.trim() !== value) onCommit(draft.trim());
      }}
    />
  );
};
