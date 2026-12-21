import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { addMonths } from "../lib/date";

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

interface MonthInputProps {
  label: string;
  /** A valid `YYYY-MM` key. */
  value: string;
  onChange: (monthKey: string) => void;
  /** Called instead of `onChange` when the previous/next buttons are used, to act on it at once. */
  onStep?: (monthKey: string) => void;
}

/**
 * A month field that works where `<input type="month">` does not: the macOS web view that hosts the
 * desktop app shows it as a plain text box. A half-typed value never reaches `onChange` (it used
 * to produce an invalid month and `NaN` dates); previous and next buttons step by one month.
 */
export const MonthInput = ({ label, value, onChange, onStep }: MonthInputProps) => {
  const { t } = useTranslation("common");
  const [text, setText] = useState(value);
  const step = onStep ?? onChange;

  useEffect(() => setText(value), [value]);

  return (
    <div className="stacked-field month-input">
      <span>{label}</span>
      <div className="month-input__row">
        <button
          type="button"
          className="button month-input__step"
          aria-label={t("month.previous")}
          onClick={() => step(addMonths(value, -1))}
        >
          ‹
        </button>
        <input
          type="month"
          aria-label={label}
          placeholder="AAAA-MM"
          inputMode="numeric"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (MONTH_KEY.test(event.target.value)) {
              onChange(event.target.value);
            }
          }}
          onBlur={() => setText(value)}
        />
        <button
          type="button"
          className="button month-input__step"
          aria-label={t("month.next")}
          onClick={() => step(addMonths(value, 1))}
        >
          ›
        </button>
      </div>
    </div>
  );
};
