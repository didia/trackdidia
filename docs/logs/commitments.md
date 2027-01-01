# Commitments log

Back to [Documentation Log](../log.md). Canonical page: [commitments.md](../commitments.md).

| Date | Change | Canonical pages | Evidence |
|---|---|---|---|
| 2026-12-31 | A second import never undoes an edit or a delete; picks for a later day are replaced only on demand; life lines take no weekly hours; the file is refused for over-long ids or nothing left to answer | [commitments.md](../commitments.md), [multi-device-sync.md](../multi-device-sync.md#principle-answers-week-rows-and-year-settings) | `commitments-sync.convergence.test.ts`, `year-plan-file.test.ts`, `commitments.test.tsx` |
| 2026-12-31 | Notes, first saves and a second import no longer blank each other between laptops; year lists merge principles and metrics apart; "Finaliser hier" writes only what was filled in there | [commitments.md](../commitments.md), [multi-device-sync.md](../multi-device-sync.md#principle-answers-week-rows-and-year-settings) | `commitments-sync.convergence.test.ts`, `PreviousDayReviewCard.test.tsx` |
| 2026-12-31 | Review fixes before release: import writes goals and weeks only if absent and refuses unreadable plans; week cards and plan fields write only what you changed; "Sans objet" is never replaced; today's priorities survive planning tomorrow | [commitments.md](../commitments.md), [multi-device-sync.md](../multi-device-sync.md#principle-answers-week-rows-and-year-settings) | `repository.contract.ts`, `commitments-sync.convergence.test.ts`, `year-plan-file.test.ts`, `commitments.test.tsx`, `CommitInput.test.tsx` |
| 2026-12-31 | Year plan with daily commitments, coverage and recovery, weekly responsibilities against 168 hours, AI-assisted work log, and plan import | [commitments.md](../commitments.md) | `commitments.test.ts`, `year-plan-file.test.ts`, `commitments.test.tsx`, `YearPlanPage.test.tsx` |
