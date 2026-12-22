# UX audit for the 2027 revamp

**Status:** in progress. See [Shipped so far](#shipped-so-far); the sections below describe the app as audited.
**Audited:** 2026-12-21, on `master` at `bcf61ec`.

## The short version

TrackDidia's logic is strong, and its look is warm and consistent. The interface has not kept up
with the number of features. Every page is the same stack of large cards, so explanations, filters
and forms come first and the work comes last. Four things matter most:

1. **Edits and data can be lost.** Changing one task or goal silently drops unsaved edits in
   another. Annual goals, weekly objectives and tasks are removed in one click, with no undo.
2. **The work is below the fold.** At the default window size, Next Actions shows no tasks until you
   scroll. Today never lists what to do today.
3. **Navigation is one flat list of 20 links.** Half are hidden at the default window size, including
   Next Actions and Projects.
4. **Some numbers mislead.** Missing data can count as success, so a week that has not started
   already scores 21%.

Fix the first and fourth before the revamp: they are bugs, and a redesign would carry them over.

![Next Actions at the default window size: no task is visible](../assets/ux-audit-2027/next-actions-first-view.jpg)

*Next Actions at 1440 × 960, the default window. All 24 tasks are below the fold.*

## Shipped so far

As of 2026-12-22 (PRs #294 to #405, leaving out those of other workstreams).

| Done | Findings |
|---|---|
| Repairs | F1 to F14 |
| Navigation and layout | N1 to N4, N5 (pages, projects, open and finished tasks, journal text), N6 (in-app), N7, N8 (task lists), N9 (Next Actions), N10 |
| Today | T1 to T8 |
| Tasks and projects | G1 to G15, P1 to P6 |
| Focus | O1 to O6 |
| Daily | D1 to D7, D8 (principles page), D9, D10, D11 (tabs between journal and history), D12 |
| Reviews | R1 to R9 |
| Goals, finance, settings | A1 (folded cards), A2 to A6, M1 (folded controls), M2 to M8, S1 (jump menu), S2 to S5, S6 (principles only) |
| Wording and accessibility | C1 (French, except "Inbox" and "Pomodoro"), C2, C3 (task lists), C4, C5, Y1 to Y5 |
| Feedback and first use | X1 (undo for removals and moves), X2 to X4 |
| Visual design | V1 to V6 |
| Delight | W1 to W12 (W7 on the journal page) |

Narrower than proposed:

- S6: principles can be renamed, reordered and left untracked. Metrics stay fixed in code,
  there is one list rather than one per year, and no new principle can be added.
- D11: the journal and the history are two tabs, not one merged area.

Restore from backup (S5), the menu bar timer and capture (W10) and the global shortcut are
covered by tests but were not tried in a built app. Take a manual backup before the first
real restore.

## How this was checked

- All 28 screens were opened in a private copy of the app filled with made-up data: 24 next
  actions, 14 inbox items, 8 projects, 60 days of entries, 6 goals and 3 months of transactions.
  No real database was read.
- Screens were measured at 1440 × 960 (default). Five of them were also measured at 1100 × 760
  (minimum), and six with no data.
- Findings marked **Tested** were reproduced by using the app. **Seen** means visible on screen.
  **Code** means read in the source but not reproduced.

**Not covered:** the installed Mac app itself (tray, notifications, folder pickers, sync, Oura and
Google Health connection), live AI answers, the multi-step finance import, the Sync page, the
work-profile layout, VoiceOver, and how often each screen is really used. The last one matters
most; see [Decisions](#decisions-to-make-first).

**Impact** is High, Medium or Low for daily use. **Effort** is S (one component), M (several files
or a new shared component) or L (a new flow or a data change).

## 1. Fix before the revamp

These are defects, not design choices.

| ID | What happens | Fix | Impact | Effort |
|---|---|---|---|---|
| F1 | **Unsaved task edits disappear.** Open a task, edit it, then complete another one: the first closes and the edit is gone. A task added through the LLM bridge does the same. Leaving the page also drops the edit without warning. **Tested** ([GtdTaskCard.tsx:84](../../src/components/GtdTaskCard.tsx)) | Keep the draft unless that task really changed; save edits automatically | High | S |
| F2 | **Unsaved goal edits disappear** when you save another goal. This includes monthly notes and blockers. **Tested** ([AnnualGoalsPage.tsx](../../src/pages/AnnualGoalsPage.tsx)) | Same as F1 | High | S |
| F3 | **History drops metric and principle changes** when you pick another date before saving. Notes save themselves; metrics do not, and nothing says so. **Tested** ([HistoryPage.tsx](../../src/pages/HistoryPage.tsx)) | Save everything automatically, as Morning and Evening already do | High | S |
| F4 | **One click deletes for good.** Annual goals (with their history) and weekly objectives have no confirmation or undo. "Retirer" on a task and "Annuler" on a recurrence also act at once. Bulk actions do ask. **Tested** | Undo message for tasks and recurrences; confirmation for goals and objectives | High | M |
| F5 | **Missing screen time counts as a perfect score.** No entry is read as 0 minutes, which gives 200% on that axis. An unstarted week scores 21%, and the coach calls screen time the "strongest axis". **Seen** ([weekly-review.ts:58](../../src/domain/weekly-review.ts)) | Leave missing data out of the score and show "pas de données" | High | M |
| F6 | **The month picker does not work on Mac.** The Mac web view turns it into a plain text box. Deleting one character on Mois shows `NaN-NaN-NaN`. **Tested** by checking the Mac web view and simulating its text box ([MonthlyReviewPage.tsx:302](../../src/pages/MonthlyReviewPage.tsx), [AnnualGoalsPage.tsx:962](../../src/pages/AnnualGoalsPage.tsx)) | Previous / month / next control, as Budget has | High | S |
| F7 | **Enter does not add a task.** The same is true for projects and recurrences. After clicking "Ajouter", the cursor leaves the field, so each new item needs another click. **Tested** | Submit on Enter and keep the cursor in the field | High | S |
| F8 | **Internal codes show in suggestions:** `[annual-goal:7e831139-…] 43/100`, `[tempsEtPlan]`, `defer`, "Horizon : now". You cannot tell which goal you are accepting. **Seen** ([apply-proposal.ts:196](../../src/lib/ai/proposals/apply-proposal.ts)) | Show the goal, section and action names in French | High | S |
| F9 | **Scheduled opens on an empty day.** Anything dated today or earlier moves to Next Actions, so today's view is empty by design. **Seen**, confirmed in code | Open on the coming days, and include today's promoted tasks | High | S |
| F10 | **A fully paid bill raises a critical alert.** A mortgage budgeted and paid to the dollar shows "Critique : enveloppe épuisée" on Today. **Seen** ([forecast.ts:523](../../src/domain/finance/forecast.ts)) | Alert only when more spending is expected | Medium | M |
| F11 | **"Tâches complétées 67%" after 3 of 27 tasks.** It measures weekly pace, not completion. **Seen** ([daily-entry.ts:198](../../src/domain/daily-entry.ts)) | Show "3 faites" and call the ratio "Rythme" | Medium | S |
| F12 | **Local messages are labelled as AI.** "IA en cache" appears while AI is off. **Seen** ([coach-pulse-service.ts:196](../../src/lib/ai/coach-pulse-service.ts)) | Keep the original source with the saved message | Medium | S |
| F13 | **A new page opens partway down** when you leave a scrolled one. **Tested** | Go to the top on navigation; restore the position on Back | Medium | S |
| F14 | **Errors can go unseen.** If a screen crashes there is no recovery page, and a failed "Ajouter" shows nothing. **Code** | Add a recovery screen and one shared error message | Medium | S |

![Monthly suggestions showing internal goal codes](../assets/ux-audit-2027/month-raw-ids.jpg)

*F8: six suggestions that can only be told apart by their internal code.*

## 2. Navigation and page layout

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| N1 | 20 links in one list, with no groups, icons or counts. 10 are hidden at 1440 × 960 and 13 at 1100 × 760. **Tested** | Group by activity (see the [proposal](#proposed-direction)) | High | M |
| N2 | The daily quote is the largest thing in the sidebar and pushes the first link 322 px down. It is in English in a French app. | Move it to Today, as one line | High | S |
| N3 | Finance sits between Récurrences and References, splitting the GTD lists | Give it its own area | Medium | S |
| N4 | No counts: you cannot see that the inbox has 14 items without opening it | Show counts for Inbox, overdue tasks and finance items to review | High | S |
| N5 | There is no search across the app | Search and command palette (⌘K) for tasks, projects, journal and pages | High | M |
| N6 | There is no way to capture from another page or another app | Quick capture with one shortcut everywhere, then a Mac-wide one | High | M |
| N7 | Page titles are slogans ("Le terrain exécutable du moment."), with a second sentence under them and one more under each card | Use the page name as the title; keep explanations for first use | High | S |
| N8 | Adding, filtering, sorting and listing each get a full card | One compact toolbar above each list | High | M |
| N9 | Filters, sort order and the selected date reset when you leave a page | Remember them per page | Medium | S |
| N10 | The app has no Back button of its own, and links between reviews, journal and history lose your place | Back control, and links that return to where you were | Medium | S |

## 3. Today

Today should answer "what now?". It currently shows state: finance alerts, verse, coach, notes,
Pomodoro, then task counts, over 3.4 screens. No task is listed.

![Top of the Today page](../assets/ux-audit-2027/today-top.jpg)

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| T1 | Next actions, today's appointments and overdue deadlines do not appear | Put "Aujourd'hui" first: scheduled today, overdue, and a short list you choose | High | L |
| T2 | You cannot mark tasks as today's priorities. The intention is free text with no link to tasks | Pick up to three in the morning, see them all day, review them at night | High | L |
| T3 | "Ouvrir le matin" stays the main button all day | One main button that follows the day: morning, focus, evening, closed | High | S |
| T4 | Morning intention and evening reflection are both large empty boxes at any hour | Show the one that fits the time; collapse the other to a line | Medium | S |
| T5 | Finance alerts take the first 400 px, above everything personal | One line ("3 alertes finances"), except for a real cash risk | Medium | S |
| T6 | "Discipline 0%" greets you before you have answered anything | Show "2 / 14 répondus" until the day is closed | Medium | S |
| T7 | The Pomodoro and GTD cards show zeros and links the sidebar already has | Merge into one compact progress strip | Medium | M |
| T8 | The Sunday, Wednesday and first-Saturday reminders disappear the next day, even if the review was not done | Keep them until the review is closed or skipped | Medium | S |

## 4. Tasks (GTD)

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| G1 | Each task is 112 px tall. The first task on Next Actions starts at 1,093 px; the inbox shows 3 of 14 | Compact rows (about 44 px), which would show around 15 tasks | High | M |
| G2 | Every task carries 4 or 5 equal buttons: 135 buttons for 24 tasks. "Terminée" looks no different from "Retirer" | A round checkbox to complete, and other actions on hover, right-click or a "…" menu | High | M |
| G3 | The checkbox selects a task instead of completing it, unlike most task apps | Use the checkbox for completion; select with click, Shift or ⌘ | High | M |
| G4 | Reaching the first "Terminée" by keyboard takes 41 Tab presses. The app has no shortcuts. **Tested** | Arrow keys to move, plus keys to complete, open, schedule and move | High | M |
| G5 | Clarifying one inbox item opens an 818 px form with 9 fields | A guided inbox: one item at a time, with one key per decision (next, scheduled, waiting, someday, delete) | High | L |
| G6 | "Capture rapide" takes only a title | Understand dates, `#projet` and `@contexte` while typing, in French | Medium | L |
| G7 | Completed and removed tasks cannot be found again. Only today's completed tasks are listed | A "Terminées" view with search and restore | High | M |
| G8 | Each row repeats what the page already says: "Next Action" on every next action, "Sans contexte" when empty | Show only what differs: project, date, age when it is old | Medium | S |
| G9 | Next actions sort by date added. A 9:00 appointment promoted this morning is not raised | Group by: due today, overdue, by project, the rest | High | M |
| G10 | Task age has the same grey label at 1 day and 45 days | Highlight stale tasks and offer: do, defer, delegate, drop | Medium | S |
| G11 | "Tout sélectionner" takes a full row even when nothing is selected | Show the bulk bar only after a selection | Medium | S |
| G12 | Waiting For has no field for who, since when, or when to follow up | Person, date asked and follow-up date | Medium | L |
| G13 | Someday / Maybe and References use the same card as next actions | Someday: a quick keep, activate or drop pass. References: a readable library with links | Medium | M |
| G14 | The week view stacks 7 days vertically over 3,816 px. Empty sections still take space | Seven columns, with drag and drop to reschedule | High | L |
| G15 | Deadlines on next actions do not appear in Scheduled's deadline section. **Code** | Show every active deadline there | High | S |

### Projects and recurrences

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| P1 | A project opens as an expanded card inside the list, with its notes, tasks and queue | A project page of its own | High | L |
| P2 | The list does not flag projects without a next action, although the weekly ritual asks exactly that | Flag them and let you add the action in place | High | M |
| P3 | Projects sort by status, then name, with no sense of progress | Sort by activity and flag the ones with no recent movement | Medium | M |
| P4 | "Terminer" and "Retirer" sit side by side and look the same | Main action visible, the rest in a menu | Medium | S |
| P5 | "Annuler" on a recurrence stops the whole series | Say "Arrêter la série", with undo | Medium | S |
| P6 | Six filters stand above six recurrences | One search field, with filters on demand | Low | S |

## 5. Focus (Pomodoro)

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| O1 | The floating timer (380 × 254 px) covers task buttons on the right. **Tested** | A slim bar in the sidebar or header | High | M |
| O2 | The timer reads `00:00` when idle | Show `25:00` | Medium | S |
| O3 | The clock is an oval with a fixed ring, so it does not show progress | A real circular progress ring | Low | S |
| O4 | You choose a task from one long drop-down list | Start from the task or today's list, with search | Medium | M |
| O5 | Session lengths are fixed at 25 / 5 / 25 | Editable lengths, with a longer focus option | Medium | M |
| O6 | The history covers today only | Weekly focus by project, for the reviews | Medium | M |

![The floating timer covering task buttons](../assets/ux-audit-2027/pomodoro-overlay.jpg)

*O1: the timer hides the Pomodoro, Terminée and Retirer buttons of the tasks behind it.*

## 6. Morning, evening and history

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| D1 | "Finaliser hier" comes first in the morning and fills 1,400 px when yesterday is incomplete. The day's intention starts nearly two screens down | Start with today; offer yesterday as a one-line prompt | High | S |
| D2 | Every principle is a tall row with small Oui / Non buttons far to the right | Compact grid with large targets and keyboard entry (O / N) | High | M |
| D3 | The evening asks all 14 principles again, including the morning ones, plus 11 metrics | Show only what is unanswered; fold what is done | High | S |
| D4 | 5 of the 11 metrics are calculated by the app but look like empty fields to fill | Show them as facts with a small "corriger" link | High | S |
| D5 | Values from Oura or Google Health appear as pale placeholder text, so they look unfilled. **Code** | Show them as filled values, keeping the source line | Medium | S |
| D6 | "Rétro journalier" and "Objectifs atteints" are ticked by hand while the app knows if the reflection is written | Fill in what can be known, and let you change it | Medium | M |
| D7 | Nothing shows what is left to do or that your answers are saved | Step progress ("3 sur 5") and a quiet "Enregistré" | High | S |
| D8 | There is no trace of continuity: no streaks, trends or comparison with your usual | Small 14-day trends next to each metric and principle | High | M |
| D9 | On first launch, the morning page is 4.7 screens because it asks about a "yesterday" before the app was used | Skip yesterday until there is a first entry | Medium | S |
| D10 | History is a wall of up to 90 date tiles, nearly all reading "Journée clôturée" | A calendar heat map coloured by discipline or sleep | High | M |
| D11 | History and Journal are two pages about the same days | One "Journal" area: calendar, day, and reading view | Medium | L |
| D12 | The journal opens on this week only and has no search | Open on recent entries, with text search and "il y a un an" | Medium | M |

## 7. Reviews

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| R1 | The weekly ritual starts 4,700 px down an 8-screen page. The monthly one starts at 4,400 px. Finishing is at the very bottom | A guided flow: one step per screen, with progress and a way to resume later | High | L |
| R2 | The date picker is the first card, though you nearly always want the current review | Move it to the header: previous, current, next | High | S |
| R3 | Weekly scores appear in three separate cards (Vue d'ensemble, RescueTime, Axes automatiques), with overlapping numbers | One scorecard: value, target, change from last week | High | M |
| R4 | There are no charts in the weekly or monthly reviews | Trend lines for sleep, screen time, focus and discipline | High | M |
| R5 | Coach drafts come before you have read or written anything. The month opens with 9 of them, each with a bold "Accepter" | Offer each draft inside the section it fills, after you write | High | M |
| R6 | Future days read "TRC : Non, Écran : 0 min", like failures | Leave them blank | Medium | S |
| R7 | Mi-semaine lists 14 "Pas assez de données" cards, 2,300 px in all, before "Ce que je change" | Fold them into one line; move the decision near the top | High | S |
| R8 | Screen time for the month reads "2194 min" | Use "36 h 34" and a daily average | Medium | S |
| R9 | Weekly ritual steps send you to other pages, with no way back to the step | Open the list beside the review, or add a "Retour à la revue" bar | High | M |

## 8. Annual goals

This is the longest page: **15 screens and 136 fields for six goals**. It matters most in January.

![One goal card, with settings, progress and evaluation all open](../assets/ux-audit-2027/goal-card.jpg)

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| A1 | Each goal is always an open form of about 1,800 px. Goals start 3.8 screens down | One line per goal: progress, pace, trend. Details on a goal page | High | L |
| A2 | Setup, progress and monthly evaluation are mixed in one form | Three separate moments: define, track, evaluate | High | L |
| A3 | The coach repeats the same advice for each goal ("Bloquer un créneau hebdomadaire…"), above the goals | One short pace note on each goal | High | M |
| A4 | The empty "Ajouter un objectif" form always sits above your goals | A button that opens a guided form | Medium | S |
| A5 | There is no year-end step to close 2026 and prepare 2027 | A yearly review: close, carry over, choose next year's goals | High | L |
| A6 | Goals are not linked to projects or tasks | Link projects to goals and show which goals had no work this week | High | L |

## 9. Finance

Finance is the best-designed area: it has its own tabs, a clear overview and real charts. Use the
overview as the model for the rest of the app.

![Transactions: three per screen](../assets/ux-audit-2027/finance-transactions.jpg)

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| M1 | Transactions are cards of about 240 px with all edit controls open; 25 fill 7 screens | A dense table with amounts aligned right and categories edited in place | High | M |
| M2 | Nine tabs of equal weight, including Règles and Catégories, which are used rarely | Aperçu, Transactions, Budget, Rapports; the rest under "Gérer" | Medium | S |
| M3 | Budget repeats three shortcut buttons and a rule selector for every category (4.7 screens) | A table with assigned, spent and available; shortcuts in a menu | High | M |
| M4 | "Assigner tout le prêt à assigner" is on every row and acts in one click: it moved the whole 24,939 $ into Épicerie. **Tested** | Ask first, or offer undo | High | S |
| M5 | Reports are mostly lists. Amounts are joined to names by a dash and cannot be compared | Bars and trends as in the overview, with quick periods | Medium | M |
| M6 | Overdue bills stay under "à venir" with a past date and no warning | Mark them "En retard" | Medium | S |
| M7 | Accounts and Categories open with an add form or household members before the actual list | List first, "Ajouter" as a button | Medium | S |
| M8 | Some text uses "vous" while the rest of the app says "tu". "Compte : Toutes" should be "Tous" | Correct with the wording pass (C1, C2) | Low | S |

## 10. Settings

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| S1 | One page of 11 screens and 16 cards, with no menu or search | Sections with a side menu: Général, Quotidien, IA, Finances, Connexions, Sauvegarde, Avancé | High | M |
| S2 | AI comes first, and much of it is for developers (prompt versions, payload preview, token limits) | Move them to "Avancé" | High | S |
| S3 | Backup status is 8 screens down | Put it near the top, and show a warning in the app when a backup is late | High | S |
| S4 | Eight save buttons, each for its own section. Nothing marks unsaved changes | Save switches at once; show "Non enregistré" for text fields | High | M |
| S5 | There is no way to restore a backup from the app | A guided restore, needed before sync is used widely | High | L |
| S6 | Metrics and principles cannot be edited; they are fixed in code | Let you choose, rename and order them each year | High | L |

## 11. Across the whole app

### Wording

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| C1 | French and English are mixed: "Next Actions", "Someday", "Inbox", "Deadline", "bucket", "backup", "preview", "Skipper". The language differs even inside one sentence | Choose one vocabulary and apply it everywhere | High | M |
| C2 | "tu" and "vous" are both used | Keep "tu" | Medium | S |
| C3 | Text describes how the app was built: "Les anciennes listes Google…", "pour V1", "informatif, sans accept-step" | Remove it, or say what it does for you | Medium | S |
| C4 | Dates appear in three forms: "21 déc.", "lundi 21 décembre 2026", "2026-12-21" | One short and one long format | Medium | S |
| C5 | Counts read "0 planifiée(s)", "1 jours écoulés" | Use proper plural forms | Low | S |

### Feedback and first use

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| X1 | Completing, adding or moving a task gives no confirmation; the row just disappears | One shared message area with undo | High | M |
| X2 | Loading shows a line of plain text, then the page jumps | Keep the layout in place while loading | Low | S |
| X3 | Empty pages say what is missing, not what to do | One sentence and one button | Medium | S |
| X4 | There is no first-run guide, though many features are off by default | A short setup: profile, principles, backup folder, optional features | Medium | M |

### Accessibility

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| Y1 | Selected Oui / Non buttons and filter chips are marked by colour only, so a screen reader cannot tell. **Tested**: 0 of 28 toggles and 0 of 12 chips | Announce the selected state | High | S |
| Y2 | The page's main heading for screen readers is the quote, on every page | Use the page name | Medium | S |
| Y3 | Field borders are nearly invisible (contrast 1.35; 3 is the usual minimum). Placeholder text is 3.1 and disabled buttons are 2.4 | Darker borders and placeholders. Normal text already passes | Medium | S |
| Y4 | Some fields have no label: 25 in Transactions, 16 in Budget, 6 in Goals, and every quick-add box | Add labels | Medium | S |
| Y5 | After a task is completed or removed, keyboard focus is lost | Move it to the next task | Medium | S |

### Visual design

| ID | What happens | Opportunity | Impact | Effort |
|---|---|---|---|---|
| V1 | Every block has the same border, shadow and rounded card, often nested three deep. Nothing stands out | Cards for summaries only; plain lists for the rest | High | M |
| V2 | 30 text sizes and 16 corner shapes are in use | A small set of shared sizes, spacings and colours | Medium | M |
| V3 | Several bold buttons compete: 12 on Mois, 10 in Paramètres | One main action per screen | Medium | S |
| V4 | There is no dark mode, although evening closure is a daily ritual | Dark theme that follows the Mac | Medium | M |
| V5 | Status is shown by colour with few icons, so scanning is slow | A small icon set for lists, states and navigation | Medium | M |
| V6 | At the minimum width, task buttons take more room than titles, which wrap onto two lines | Solved by compact rows (G1, G2) | Medium | – |

**Keep:** the warm palette, the serif titles, the gentle coaching tone, notes that save themselves,
the bulk-action confirmations, and the finance overview.

## 12. Making it a delight

Sections 1 to 11 remove friction. These ideas add warmth, and they only land once the friction is
gone. All of them are proposals. Several need little new logic, because the app already computes streaks,
trends, correlations and anomalies ([src/domain/insights](../../src/domain/insights/)) and today
passes them only to the coach. No screen shows them directly.

| ID | Idea | What it builds on | Impact | Effort |
|---|---|---|---|---|
| W1 | **A home page that changes with the day.** Morning: one intention and three priorities. Midday: the current task and what is next. Evening: what you did, then a calm close | Day status, coach time slots | High | L |
| W2 | **Your evening self greets your morning self.** "Hier soir, tu as écrit : finir la présentation", then one click to make it a priority. Today the text is copied silently into the intention | Tomorrow's focus | High | S |
| W3 | **One true sentence about you each day**, such as "Les jours où tu pries le matin, ta discipline est plus haute". Say it only with enough days behind it, and never as cause and effect | Correlations, trends | High | M |
| W4 | **A satisfying end of day.** Closing shows a short recap: tasks done, focus time, principles kept, one line from your reflection. Today it only returns to the home page | Evening closure | High | M |
| W5 | **Gentle continuity.** "26 jours sur 28" instead of a streak that resets to zero after one bad day | 28-day rates | High | S |
| W6 | **A year in one picture.** 365 small squares, one per day, that open that day | Daily entries, D10 | High | M |
| W7 | **Memories.** "Il y a un an, tu écrivais…" on some mornings, never every day | Journal | Medium | S |
| W8 | **A focus mode.** Starting a Pomodoro clears the screen down to the task, its notes and the time | Pomodoro, existing chime | High | M |
| W9 | **Completion that feels good.** The circle fills, the row fades, the count moves, all in under 200 ms, and still when "reduce motion" is on | Compact row (G1–G3) | High | S |
| W10 | **The timer and quick capture in the Mac menu bar**, without opening the window | Existing tray icon | High | M |
| W11 | **Family moments apart from chores.** Show the daily activity with the children or your spouse as an invitation on the home page, not one more row in Next Actions | Relationship draws | Medium | M |
| W12 | **A rare quote, in one language.** 49 of the 108 quotes are in English. Keep the French ones, let you mark favourites, and show them in a quiet moment | Quote list | Low | S |

**Start with W2, W5 and W9.** They are small and you would feel them every day. **W1 with W4** is the
centrepiece: it gives each day a beginning and an end.

**Avoid** points, badges, confetti and guilt messages. This app covers prayer, marriage and children;
a score that nags would work against its gentle tone.

## Proposed direction

Organise the app around moments instead of data types. This reduces 20 links to 5 areas, plus
Settings:

| Area | Contains | Replaces |
|---|---|---|
| **Aujourd'hui** | Today's list, focus, coach, and the morning and evening flows | Aujourd'hui, Routine du matin, Fermeture du soir, Pomodoro |
| **Tâches** | Inbox (with count), next, scheduled, waiting, someday, projects, recurrences, references, completed | 8 separate links |
| **Revues** | Week, mid-week, month, year, as guided flows | Semaine, Mi-semaine, Mois |
| **Vie** | Goals, principles, trends, journal and calendar | Objectifs annuels, Historique, Journal |
| **Finances** | Aperçu, Transactions, Budget, Rapports, Gérer | Finances |

A first sketch of Today:

```text
┌──────────────┬──────────────────────────────────────────────┐
│ ⌘K Rechercher│ Lundi 21 décembre        [Commencer le matin] │
│              │ Intention : Finir la présentation.            │
│ Aujourd'hui  │                                               │
│ Tâches    14 │ PRIORITÉS                                     │
│ Revues     • │ ○ Préparer la présentation du trimestre   ▶   │
│ Vie          │ ○ Appeler le plombier            Rénovation   │
│ Finances   3 │                                               │
│              │ À L'HEURE DITE                                │
│              │ 09:30  Rendez-vous chez le dentiste           │
│              │                                               │
│ ▶ 18:42      │ EN RETARD (2)   ▸      FINANCES : 3 alertes ▸ │
│ Paramètres   │ 3 faites · 2 focus · 2/14 principes           │
└──────────────┴──────────────────────────────────────────────┘
```

Three rules follow from the findings:

1. **Work first.** The first screen of every page shows the thing you came for.
2. **Nothing is lost.** Everything saves itself, and every removal can be undone.
3. **Only honest numbers.** Missing is not zero, and a score always says what it measures.

## Prototype of every page

[prototype.html](../assets/ux-audit-2027/prototype.html) is a clickable mock-up of the proposed
direction. Open it in a browser. It uses made-up data, saves nothing and shares no code with the app.
It covers all 28 current screens, regrouped, plus three new ones: Focus, Terminées and Année.

| Area | Pages | The idea behind each |
|---|---|---|
| **Aujourd'hui** | Matin, Journée, Soir, Focus | One landscape that follows the light: sunrise, midday, then night with a lamp in the window. Focus clears everything but the task and the time |
| **Tâches** | Inbox, Prochaines, Calendrier, Projets, En attente, Un jour, Récurrences, Références, Terminées | One inbox item at a time, one key per decision. Compact lists that work from the keyboard. A week you rearrange by dragging. Recurring tasks as the rhythm of the house, references as a library |
| **Revues** | Semaine, Mi-semaine, Mois, Année | One question per screen. Progress against the expected pace. The year as 365 squares, ending with one word for the next |
| **Vie** | Objectifs, Principes, Journal | One line per goal. "26 / 28" instead of a fragile streak. The journal reads like a page, with last year's entry below it |
| **Finances** | Aperçu, Transactions, Budget, Rapports, À classer, Gérer | The answer is the title ("Il te reste…"). Unknown merchants are sorted one at a time. Rules read as sentences |
| **Réglages** | Seven sections | Everything saves itself. Backup status is plain to see |

Each area has its own accent colour, so you know where you are. The palette and typefaces come from
the current app. Dark mode is included.

## Suggested order

| Step | Content | Why here |
|---|---|---|
| 0. Repair | F1–F14 | Protects your data now; does not depend on the redesign |
| 1. Foundations | Shared sizes and colours, compact row, undo message, period control, page header (V1, V2, X1, N7, N8, Y1–Y5) | Every later screen uses them |
| 2. Tasks | G1–G4, G7–G11, search and capture (N5, N6), W9 | Most repeated actions, and it proves the new row |
| 3. Navigation and Today | N1–N4, T1–T8, O1, W1, W2, W5 | Needs the new row and the counts |
| 4. Daily flows | D1–D9, guided inbox (G5), W4, W8 | Builds on Today |
| 5. Goals and yearly review | A1–A6, S6 | See the timing note below |
| 6. Reviews, trends, finance, settings | R1–R9, D10–D12, M1–M7, S1–S5 | Larger but used less often |

**Timing note.** Goals are set in January, before step 5 can be ready. For January 2027, F2 and F4
make the current goals page safe enough to use. A new yearly review (A5) can then target the end of
2027.

**Effect on existing specs.** [Duplication](duplication.md) and
[project scheduling](project-scheduling.md) both add actions to task or project rows that are already
crowded; do them after the new row (step 2). [Mobile](mobile-and-sync.md) should reuse the new
navigation and compact rows, so settle those first. [Work coach](work-coach.md) overlaps with G10, P2 and P3.

## Decisions to make first

1. **Which screens do you really use?** This audit judged screens equally. A read-only count of your
   own data (sessions, reviews closed, journal entries, tasks per list) would show what to simplify,
   merge or drop.
2. **French only, or French with GTD terms in English?** Recommendation: French, keeping only
   "Inbox" and "Pomodoro".
3. **Are 14 principles and 11 metrics still right for 2027?** Fewer daily questions would improve the
   evening more than any layout change.
4. **Gradual change or a full redesign?** Recommendation: gradual, in the order above, so the app stays
   usable every day.

## Measurements

At 1440 × 960 with the made-up data. "Screens" is page height divided by window height.

| Screen | Screens | Buttons | Fields | Notes |
|---|---|---|---|---|
| Objectifs annuels | 15.2 | 24 | 136 | First goal at 3,692 px |
| Paramètres | 11.1 | 20 | 44 | 16 cards |
| Semaine | 8.0 | 27 | 13 | Ritual at 4,703 px |
| Mois | 7.9 | 33 | 12 | Ritual at 4,421 px |
| Finances, Transactions | 7.2 | 77 | 82 | 25 rows shown |
| Mi-semaine | 6.7 | 3 | 1 | Decision field at 5,929 px |
| Finances, Budget | 4.7 | 50 | 32 | |
| Historique | 4.6 | 87 | 15 | |
| Fermeture du soir | 4.1 | 30 | 13 | |
| Next Actions | 4.0 | 135 | 27 | First task at 1,093 px |
| Routine du matin | 3.9 | 30 | 10 | Intention at 1,771 px |
| Today | 3.4 | 4 | 2 | No task listed |
| Finances, Catégories | 3.3 | 47 | 3 | |
| Finances, Aperçu | 2.9 | 18 | 0 | |
| Finances, Rapports | 2.8 | 7 | 2 | |
| Inbox | 2.3 | 58 | 15 | 3 of 14 items visible |
| Finances, Comptes | 2.2 | 12 | 15 | |
| Projects | 2.0 | 59 | 2 | First project at 962 px |
| Récurrences | 1.7 | 19 | 9 | |
| Someday / Maybe | 1.6 | 38 | 7 | |
| Waiting For | 1.4 | 30 | 5 | |
| Pomodoro | 1.3 | 3 | 2 | |

Journal, References, Scheduled, and Finance's Importer, Revue and Règles each fit on one screen with
this data.
