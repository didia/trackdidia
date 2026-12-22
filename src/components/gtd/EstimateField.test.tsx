import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { createTaskFromInput } from "../../lib/gtd/engine";
import { EstimateField } from "./EstimateField";

const Harness = ({ onChange }: { onChange: (minutes: number | null) => void }) => {
  const [minutes, setMinutes] = useState<number | null>(null);
  return (
    <EstimateField
      task={{ ...createTaskFromInput({ title: "Trier" }), estimateMinutes: minutes }}
      onChange={(next) => {
        setMinutes(next);
        onChange(next);
      }}
    />
  );
};

describe("EstimateField", () => {
  it("picks a choice, and clears it on a second tap", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const half = screen.getByRole("button", { name: "30 min" });
    fireEvent.click(half);
    expect(onChange).toHaveBeenLastCalledWith(30);
    expect(half.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(half);
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("keeps what is typed past a day, and brings it down to a day on leaving", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole("spinbutton") as HTMLInputElement;
    for (const typed of ["1", "15", "150", "1500"]) {
      fireEvent.change(input, { target: { value: typed } });
    }
    expect(input.value).toBe("1500");
    fireEvent.blur(input);
    expect(input.value).toBe("1440");
    expect(onChange).toHaveBeenLastCalledWith(1440);
  });
});
