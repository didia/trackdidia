# Implementation specs

`todo/` contains approved specifications that are not fully shipped, including work that
is unstarted or in progress. It is the valid lifecycle state until implementation, tests,
and canonical documentation updates ship.
`done/` contains fully implemented specifications.

Move a specification from `todo/` to `done/` only after its implementation, tests, and
canonical `docs/` updates have shipped. Specs are planning and historical records; the
current-product behavior remains documented in [`docs/`](../docs/).

## Index

- [`todo/assistant-driven.md`](todo/assistant-driven.md) — code shipped, checks in the installed app
  left: let the user's own
  Claude client prepare the day, evening and week through the LLM bridge, with an action journal, undo,
  per-client rights and limits set in code. Supersedes the "no write tools" rule of `work-coach.md` on
  the personal profile.
- [`todo/ai-provider-switching.md`](todo/ai-provider-switching.md) — approved, in progress: switch in
  one click between Claude, ChatGPT (both through the subscription's own command-line tool) and
  OpenRouter for every in-app AI call.
- [`todo/mobile-and-sync.md`](todo/mobile-and-sync.md) — approved, unshipped lean iOS
  companion app and decentralized desktop↔phone sync engine.
- [`done/multi-laptop-sync.md`](done/multi-laptop-sync.md) — implemented: personal
  laptops sync everything, a work laptop syncs only GTD + Pomodoro, through per-device state bundles
  in two Drive folders, with pull-before-generators at startup. Shares its merge engine with
  `mobile-and-sync.md`.
- [`todo/ux-audit-2027.md`](todo/ux-audit-2027.md) — draft, awaiting review: UX audit of every
  main screen with prioritized opportunities, a proposed navigation and a suggested order for the
  2027 revamp.
- [`todo/project-scheduling.md`](todo/project-scheduling.md) — draft, awaiting review: schedule a
  project for a later day. A `scheduled` project is inactive (its tasks stay Planned, nothing
  auto-promotes), shows on the Scheduled screen and in Google Calendar, and becomes a normal
  active project on its day.
- [`todo/work-coach.md`](todo/work-coach.md) — draft, awaiting review: GTD + Pomodoro work
  coach with a deterministic GTD health engine, read-only LLM bridge tools and shipped MCP
  prompts for the user's own Claude client (no OpenRouter).
- [`todo/duplication.md`](todo/duplication.md) — draft, awaiting review: duplicate a single task
  or an entire project; project copies are fresh entities whose tasks all land in Planned.
- [`done/calendar-sync.md`](done/calendar-sync.md) — implemented one-way Google Calendar sync
  of Scheduled and Planned tasks with a date (disabled by default).
- [`done/finance.md`](done/finance.md) — implemented household finances: CSV import,
  heuristic + learned + AI categorization, Mint-style tracking, YNAB-style envelope budgets,
  and proactive runout forecasting. All 8 phases shipped.
- [`done/mid-week-review.md`](done/mid-week-review.md) — implemented dedicated `/mi-semaine`
  page: pro-rated pace per signal, RescueTime snapshot cache, saved decisions with a
  before/after card on `/semaine`, and AI steering. The optional journal feed (PR C) was not
  shipped.
- [`done/ai-integration-v2.md`](done/ai-integration-v2.md) — implemented AI integration v2.
- [`done/email-triage.md`](done/email-triage.md) — multi-account email triage (implemented, then removed on 2026-10-12 in favor of the MCP bridge).
- [`done/project-planned-tasks.md`](done/project-planned-tasks.md) — implemented Project
  Planned Tasks feature.
- [`done/weekly-review-caching.md`](done/weekly-review-caching.md) — §1 RescueTime snapshot
  cache, §2 compact weekly RescueTime goal lines, and §3 last-good weekly coach synthesis
  fallback (all shipped).
