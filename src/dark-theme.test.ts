import { readFileSync } from "node:fs";
// @ts-expect-error: a plain build script without type declarations.
import { buildDarkTheme } from "../scripts/build-dark-theme.mjs";

describe("dark theme", () => {
  it("is up to date with the light stylesheets (run `node scripts/build-dark-theme.mjs`)", () => {
    expect(readFileSync("src/styles-dark.css", "utf8")).toBe(buildDarkTheme());
  });
});
