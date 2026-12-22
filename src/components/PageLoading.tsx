/** Holds the shape of a page while it loads, so nothing jumps when the content arrives. */
export const PageLoading = ({ label, inline = false }: { label: string; inline?: boolean }) => (
  <div className={inline ? "skeleton" : "page skeleton"} role="status">
    <span className="visually-hidden">{label}</span>
    {inline ? null : <div className="skeleton__block skeleton__block--header" />}
    <div className="skeleton__block" />
    <div className="skeleton__block" />
    {inline ? null : <div className="skeleton__block" />}
  </div>
);
