import { candidateReviewReminders } from "./review-reminders";

const keys = (today: string) => candidateReviewReminders(today).map((item) => item.key);

describe("review reminders", () => {
  it("keeps asking for last week all week", () => {
    for (const day of ["2026-09-20", "2026-09-22", "2026-09-26"]) {
      expect(keys(day)).toContain("weekly:2026-09-13");
    }
  });

  it("asks for the mid-week look from Wednesday to Saturday", () => {
    expect(keys("2026-09-15")).not.toContain("midWeek:2026-09-13");
    expect(keys("2026-09-16")).toContain("midWeek:2026-09-13");
    expect(keys("2026-09-19")).toContain("midWeek:2026-09-13");
  });

  it("moves to the month just ended on the first Saturday", () => {
    // April 2026: the 1st is a Wednesday, the first Saturday the 4th.
    expect(keys("2026-04-03")).toContain("monthly:2026-02");
    expect(keys("2026-04-04")).toContain("monthly:2026-03");
    expect(keys("2026-04-30")).toContain("monthly:2026-03");
    // August 2026 starts on a Saturday.
    expect(keys("2026-08-01")).toContain("monthly:2026-07");
    expect(keys("2026-08-07")).toContain("monthly:2026-07");
  });
});
