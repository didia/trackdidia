/** A number written when the field loses focus; an empty field is "not known", never zero. */
export const NumberField = ({
  label,
  name,
  value,
  placeholder,
  max,
  onCommit,
}: {
  label: string;
  /** Accessible name when the visible label repeats on the page. */
  name?: string;
  value: number | null;
  placeholder?: string;
  max?: number;
  onCommit: (value: number | null) => void;
}) => (
  <label className="stacked-field">
    <span>{label}</span>
    <input
      key={value ?? "empty"}
      type="number"
      inputMode="decimal"
      min={0}
      max={max}
      step="any"
      aria-label={name ?? label}
      placeholder={placeholder}
      defaultValue={value ?? ""}
      onBlur={(event) => {
        const raw = event.target.value.trim();
        const next = raw === "" ? null : Number(raw);
        const valid = next === null || (Number.isFinite(next) && next >= 0 && next <= (max ?? 1e6));
        if (!valid) event.target.value = value === null ? "" : String(value);
        else if (next !== value) onCommit(next);
      }}
    />
  </label>
);
