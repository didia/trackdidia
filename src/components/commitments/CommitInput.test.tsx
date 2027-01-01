import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CommitInput } from "./CommitInput";

describe("CommitInput", () => {
  it("never writes back a value replaced since you typed it", () => {
    const onCommit = vi.fn();
    const { rerender } = render(<CommitInput aria-label="nom" value="a" onCommit={onCommit} />);
    const input = screen.getByLabelText("nom");
    fireEvent.change(input, { target: { value: " b " } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith("b");

    // An import puts the first value back: the field follows, and leaving it writes nothing.
    rerender(<CommitInput aria-label="nom" value="c" onCommit={onCommit} />);
    expect(input).toHaveValue("c");
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});
