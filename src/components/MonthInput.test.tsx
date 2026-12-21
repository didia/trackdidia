import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MonthInput } from "./MonthInput";

const Harness = ({ onChange }: { onChange: (key: string) => void }) => {
  const [value, setValue] = useState("2026-12");
  return (
    <MonthInput
      label="Mois à relire"
      value={value}
      onChange={(key) => {
        setValue(key);
        onChange(key);
      }}
    />
  );
};

describe("MonthInput", () => {
  it("never reports a half-typed month", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    const input = screen.getByLabelText("Mois à relire");
    await user.clear(input);
    await user.type(input, "2026-0");
    expect(onChange).not.toHaveBeenCalled();

    await user.type(input, "4");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("2026-04");
  });

  it("rejects an impossible month and falls back to the last good one on blur", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    const input = screen.getByLabelText("Mois à relire");
    await user.click(input);
    fireEvent.change(input, { target: { value: "2026-13" } });
    expect(onChange).not.toHaveBeenCalled();

    await user.tab();
    expect(input).toHaveValue("2026-12");
  });

  it("steps by one month across a year boundary", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByRole("button", { name: "Mois suivant" }));
    expect(onChange).toHaveBeenLastCalledWith("2027-01");
    expect(screen.getByLabelText("Mois à relire")).toHaveValue("2027-01");

    await user.click(screen.getByRole("button", { name: "Mois précédent" }));
    await user.click(screen.getByRole("button", { name: "Mois précédent" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-11");
  });
});
