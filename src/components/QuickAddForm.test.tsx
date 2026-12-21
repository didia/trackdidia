import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { QuickAddForm } from "./QuickAddForm";

const Harness = ({ onAdd }: { onAdd: (title: string) => Promise<void> }) => {
  const [value, setValue] = useState("");
  return (
    <QuickAddForm
      value={value}
      onChange={setValue}
      placeholder="Nouvelle entrée"
      buttonLabel="Ajouter"
      onSubmit={async () => {
        await onAdd(value);
        setValue("");
      }}
    />
  );
};

describe("QuickAddForm", () => {
  it("adds on Enter, empties the field and keeps the cursor there", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn(async () => undefined);
    render(<Harness onAdd={onAdd} />);

    const input = screen.getByLabelText("Nouvelle entrée");
    await user.type(input, "Appeler le plombier{Enter}");

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("Appeler le plombier"));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(input).toHaveFocus();
  });

  it("adds with the button and ignores blank input", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn(async () => undefined);
    render(<Harness onAdd={onAdd} />);

    const button = screen.getByRole("button", { name: "Ajouter" });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText("Nouvelle entrée"), "   {Enter}");
    expect(onAdd).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Nouvelle entrée"), "Un jour");
    await user.click(button);
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("   Un jour"));
  });

  it("shows a failure and keeps what was typed", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn(async () => {
      throw new Error("Base verrouillée");
    });
    render(<Harness onAdd={onAdd} />);

    await user.type(screen.getByLabelText("Nouvelle entrée"), "Perdu ?{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("Base verrouillée");
    expect(screen.getByLabelText("Nouvelle entrée")).toHaveValue("Perdu ?");

    // Editing the text clears the old message.
    await user.type(screen.getByLabelText("Nouvelle entrée"), "!");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
