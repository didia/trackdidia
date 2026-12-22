import { describe, expect, it } from "vitest";
import { getQuoteOfTheDay } from "./quote-of-the-day";

describe("getQuoteOfTheDay", () => {
  it("only shows French quotes, one per day", () => {
    const languages = new Set<string>();
    for (let day = 1; day <= 365; day += 1) {
      languages.add(getQuoteOfTheDay(new Date(2027, 0, day)).language);
    }

    expect([...languages]).toEqual(["fr"]);
    expect(getQuoteOfTheDay(new Date(2027, 0, 5))).toBe(getQuoteOfTheDay(new Date(2027, 0, 5, 23)));
  });
});
