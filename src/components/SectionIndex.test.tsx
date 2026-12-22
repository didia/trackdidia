import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { SectionCard } from "./SectionCard";
import { SectionIndex } from "./SectionIndex";

const Page = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [extra, setExtra] = useState(false);
  return (
    <div ref={ref}>
      <SectionIndex container={ref} label="Sections" />
      <SectionCard title="Sauvegarde">
        <button type="button" onClick={() => setExtra(true)}>
          Ajouter
        </button>
      </SectionCard>
      {extra ? <SectionCard title="Santé">x</SectionCard> : null}
    </div>
  );
};

describe("SectionIndex", () => {
  it("lists the section titles, follows new ones, and jumps with focus", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const index = screen.getByRole("navigation", { name: "Sections" });
    expect(within(index).getByRole("button", { name: "Sauvegarde" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    expect(await screen.findByRole("button", { name: "Santé" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Santé" }));
    expect(screen.getByRole("heading", { name: "Santé" })).toHaveFocus();
  });
});
