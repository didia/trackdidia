import { type RefObject, useEffect, useState } from "react";

interface SectionIndexProps {
  /** The element whose `.panel > header h2` headings become the entries. */
  container: RefObject<HTMLElement>;
  label: string;
}

/**
 * A row of jump buttons built from a long page's section titles, so a setting is one click away
 * instead of several screens of scrolling. Sections that appear later are picked up.
 */
export const SectionIndex = ({ container, label }: SectionIndexProps) => {
  const [titles, setTitles] = useState<string[]>([]);

  useEffect(() => {
    const root = container.current;
    if (!root) {
      return;
    }
    const read = () => {
      const next = [...root.querySelectorAll(".panel h2")].map(
        (heading) => heading.textContent ?? "",
      );
      setTitles((current) => (current.join("\n") === next.join("\n") ? current : next));
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [container]);

  const jump = (title: string) => {
    const heading = [...(container.current?.querySelectorAll<HTMLElement>(".panel h2") ?? [])].find(
      (candidate) => candidate.textContent === title,
    );
    heading?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  };

  return (
    <nav className="section-index" aria-label={label}>
      {titles.map((title) => (
        // The label is drawn by CSS so the section title exists only once in the page's text.
        <button
          key={title}
          type="button"
          className="tag-chip"
          aria-label={title}
          data-label={title}
          onClick={() => jump(title)}
        />
      ))}
    </nav>
  );
};
