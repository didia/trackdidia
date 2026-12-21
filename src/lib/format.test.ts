import { formatDuration } from "./format";

describe("formatDuration", () => {
  it.each([
    [0, "0 min"],
    [42, "42 min"],
    [60, "1 h"],
    [65, "1 h 05"],
    [2194, "36 h 34"],
    [-5, "0 min"],
  ])("formats %s minutes as %s", (minutes, expected) => {
    expect(formatDuration(minutes)).toBe(expected);
  });
});
