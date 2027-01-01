# Commitments and the year plan

Daily commitments, weekly responsibilities and the plan of a year (`/plan`). Nothing here shows
until a year has a plan, and a year without one follows the closest earlier year.

The plan is personal content: it lives in your settings (`yearPlans`, keyed by year, synced between
personal laptops), never in the code. It holds the mission, the rules, the Sunday questions, the
friction causes, the commitments, the monthly targets, the weekly aims and the hours of a week.
Laptops [merge it year by year](multi-device-sync.md#principle-answers-week-rows-and-year-settings).

## Daily commitments

A commitment is a **group of principles read together**, not a second place to answer. Its state
comes from the answers of the day (`principleChecks`), so a tap on Today, in the evening closure or in
the history is the same answer.

| Field | Meaning |
|---|---|
| `keys` | The principles it reads |
| `rule` | `all`: every applicable principle must be kept. `any`: one is enough, and only all of them missed is a miss |
| `implies` | Principles a "Oui" answers too when they have no answer yet; the opposite never happens |
| `dueTime` | Local time from which no answer is a gap; empty means the end of the day |

Beside an answer, `daily_entries.principle_details_json` keeps what does not fit in yes or no: "Sans
objet" with its reason and, after a miss, when you start again and what got in the way. No cause is
ever chosen for you. "Sans objet" is offered only for principles the plan reads, and leaves the
discipline score's denominator. It counts as an answer: neither an implied "Oui", the evening
reflection shortcut, a suggestion nor an assistant question replaces it. That protects an answer the
laptop holds: between two laptops that have not synced, the later write wins, implied or not. The answer and "Sans objet" are one
decision, stored as one value in `principles_json` (`"not_applicable"` beside yes and no), so
[between laptops the later one wins](multi-device-sync.md#principle-answers-week-rows-and-year-settings). The reason, the causes and
the restart note are kept apart, each under its own `<principle>.<note>` key so laptops merge them one
by one, and shown only while the answer they describe stands; writing one never changes the answer. An implied or inferred "Oui" is written only where
nothing is decided yet, and only keeping a commitment itself implies others: answering one of the
principles it implies does not.

### States and figures

Tenu, Manqué, Sans objet, Non renseigné, and À venir for what is not due yet.

- **Engagements tenus** = kept ÷ (kept + missed). Without a recorded decision there is no score.
- **Renseigné** = (kept + missed) ÷ what was due and applied. Always shown beside the first figure;
  while something is missing or still to come, the first one is marked "provisoire".
- A week or a month adds up decisions; it never averages the days' percentages.
- **Reprises** = misses followed by "Tenu" at the next recorded occasion.
- The least regular commitment is named from three recorded days on.
- No overall score is made from these figures, and they do not enter the weekly score.

### On screen

- **Today** (`CommitmentsCard`): the main priority, the next occasion, the commitments and the two
  figures. After a miss, a field asks when you start again and the next day recalls it. After two
  recorded misses in a row, the card suggests a smaller action or another trigger.
- **Evening closure** (`TomorrowPriorities`): up to three priorities for tomorrow, the first one being
  the main one. They use the priorities Today already shows. Only tasks still open count towards the
  three, and today's picks are kept as today's before tomorrow's take their place. Picks already
  prepared for a later day are only replaced after you ask for it. The picks stay on their laptop.
- **Week and month** (`CommitmentPeriodCard`): the figures against the month's target, a row of days
  per commitment grouped by dimension, the causes you noted and, for a week, the aims and the
  Sunday questions. A plan without daily commitments still shows its aims and questions.

Weekly aims follow the month the week starts in, and are capped at the days that applied; an aim on a
principle hidden that year, and read by no commitment, is not shown. Weeks stay
[Sunday to Saturday](reviews-and-goals.md#calendar-model): the week of a new year's first days counts
only the days from January 1 when the old year has no plan.

## Responsibilities of the week

Each `work` line of the budget has a card per week: planned and real hours, one promised result,
delivered or not, a blocker and a next action (`weekly_commitments`, one row per week and line, whose
`fields_json` holds only what was written; laptops merge it field by field).
Empty planned hours follow the year's plan; changing them changes that week only.

All lines are taken from 168 hours. A `life` line always counts its planned hours from the plan and
takes no confirmed time, whatever its weeks held while it was a `work` line. Under the plan's free margin (5 hours by default) the week is
shown as overloaded, and nothing is changed or scheduled for you. When a line names a GTD context,
the time confirmed in [Mon temps](time-allocation.md) for it is offered as real hours, on tap. Confirmed
time is local to each laptop, so that suggestion only knows this one.

From a finished week, "Semaine suivante" opens the next one to plan it. A card writes only the field
you changed, then shows the stored row, so what was saved elsewhere meanwhile stays. A write that
fails is taken back off the screen, with a warning until that field is saved.

## AI-assisted work

`ai_trials` keeps one row per task: a general category, minutes estimated by hand, minutes really
spent (setup, review and rework included), interruptions, total delay and whether it passed review.
Attention saved = estimated − really spent, negative results included, added up over four weeks.
Time an agent runs alone is not counted, and the week's budget never changes because of it. Do not
write code, client or employer details in the category.

## Year plan (`/plan`)

The mission, rules, review questions, causes, each commitment's wording and due time, the monthly
targets and aims, the hours of each budget line and the free margin can be changed there. Which
principles a commitment reads, and budget names and evidence, change through the file. Changing a year that follows an earlier one
gives it its own copy. Commitments and budget lines themselves are added or removed through the file.
The year picker lists this year, the next one and every year with a plan.

### Plan file

`/plan` imports a JSON file (`parseYearPlanFile`, `src/domain/year-plan-file.ts`):

```json
{
  "format": "trackdidia-year-plan",
  "version": 1,
  "year": 2027,
  "plan": {
    "mission": "",
    "commitments": [{ "id": "move", "label": "Bouger", "keys": ["custom_move"] }],
    "budget": [{ "id": "x", "label": "Emploi", "hours": 40 }]
  },
  "principles": { "added": [{ "key": "custom_move", "label": "X" }], "order": [], "hidden": [], "names": {} },
  "goals": [],
  "weeks": [{ "weekStartDate": "2027-01-03", "lineId": "x", "plannedHours": 2 }]
}
```

The file is refused as a whole when something in it cannot be read, and a preview says what will
change before anything is written:

- `plan` must hold `commitments` and `budget` arrays and not be empty. Every commitment needs an `id`,
  a `label` and at least one key; every budget line an `id`, a `label` and `hours`. Ids, aim keys and
  added principle keys are unique. A field with the wrong type or out of range (hours 0 to 168,
  percentages 0 to 100, days 0 to 7) is an error, never a default.
- A week starts on a real Sunday, its Saturday falls in the plan's year (so the first one may start in
  December), it names a `work` budget line, and each week and line appear once. Goal ids are unique.
- `year` is a number or a string of four digits. Goal and budget line ids are at most 80 characters.
- A file that would leave the year with no principle to answer is refused.

Importing replaces that year's plan. It never changes an existing annual goal (same `id`), an existing
week row, an answer or another year, so it can be run again. Goals and week rows are written only if
absent at the time of the write; those saved since the preview are reported as left unchanged. A
second laptop that imports the same file before it has synced creates the same goals again; the merge
[keeps what was edited](multi-device-sync.md#principle-answers-week-rows-and-year-settings). The
preview lets you choose whether the principles listed in `hidden` stop being asked that year; one
that a commitment reads is never hidden, and past answers stay.

There is no export of the plan alone; it is part of the [backups](storage-and-backups.md#backup-behavior).

## Source map

| Concern | Source |
|---|---|
| States, figures, aims, budget, AI minutes | `src/domain/commitments.ts` |
| Plan file and import rules | `src/domain/year-plan-file.ts` |
| Screens | `src/components/commitments/`, `src/pages/YearPlanPage.tsx` |
| Storage | `weekly_commitments`, `ai_trials`, `daily_entries.principle_details_json` (migration 56) |

## Related documentation

- [Daily routines](daily-routines.md)
- [Reviews and goals](reviews-and-goals.md)
- [Storage and backups](storage-and-backups.md)
- [Multi-device sync](multi-device-sync.md)
