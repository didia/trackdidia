import { type FormEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface QuickAddFormProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  buttonLabel: string;
  /** Adds the item and clears `value` itself. A rejection is shown under the field. */
  onSubmit: () => Promise<void>;
}

/**
 * A one-line "add" field: Enter or the button adds, the cursor stays in the field for the next
 * item, and a failure is shown instead of being swallowed.
 */
export const QuickAddForm = ({
  value,
  onChange,
  placeholder,
  buttonLabel,
  onSubmit,
}: QuickAddFormProps) => {
  const { t } = useTranslation("common");
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !value.trim()) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit();
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message ? failure.message : t("errors.addFailed"),
      );
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  return (
    <form className="quick-add" onSubmit={(event) => void submit(event)}>
      <div className="inline-form">
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => {
            setError("");
            onChange(event.target.value);
          }}
          placeholder={placeholder}
          aria-label={placeholder}
        />
        <button className="button button--primary" type="submit" disabled={busy || !value.trim()}>
          {buttonLabel}
        </button>
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
};
