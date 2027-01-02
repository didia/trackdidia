export const formatPercent = (value: number): string => `${Math.round(value * 100)}%`;

export const formatTimestamp = (value: string): string =>
  new Intl.DateTimeFormat("fr-CA", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));

/** "42 min", "2 h", "36 h 34": minutes read as a duration, not as a four-digit number. */
export const formatDuration = (totalMinutes: number): string => {
  const minutes = Math.max(0, Math.round(totalMinutes));
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, "0")}`;
};

const kilograms = new Intl.NumberFormat("fr-CA", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** "80,4 kg", with a no-break space so the unit never wraps alone. */
export const formatWeight = (weightKg: number): string => `${kilograms.format(weightKg)}\u00a0kg`;

const exactKilograms = new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 2 });

/** "74,65 kg", "75 kg": a weight that was set rather than measured, without rounding it to a tenth. */
export const formatExactWeight = (weightKg: number): string =>
  `${exactKilograms.format(weightKg)}\u00a0kg`;

/** "+0,3 kg", "−0,3 kg"; a change that rounds to nothing has no sign. */
export const formatWeightChange = (changeKg: number): string => {
  const size = Math.round(Math.abs(changeKg) * 10) / 10;
  const sign = size === 0 ? "" : changeKg < 0 ? "−" : "+";
  return `${sign}${formatWeight(size)}`;
};
