import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SegmentedToggle } from "./SegmentedToggle";

describe("SegmentedToggle", () => {
  it("marks the current value active and reports changes", () => {
    const onChange = vi.fn();
    render(
      <SegmentedToggle
        options={[
          { value: "day", label: "Day" },
          { value: "week", label: "Week" },
        ]}
        value="day"
        onChange={onChange}
      />,
    );
    expect(screen.getByText("Day").className).toContain("tag-chip--active");
    expect(screen.getByText("Week").className).toBe("tag-chip");
    fireEvent.click(screen.getByText("Week"));
    expect(onChange).toHaveBeenCalledWith("week");
  });

  it("exposes the selected option to assistive technology", () => {
    render(
      <SegmentedToggle
        options={[
          { value: "day", label: "Day" },
          { value: "week", label: "Week" },
        ]}
        value="week"
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Week" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Day" })).toHaveAttribute("aria-pressed", "false");
  });
});
