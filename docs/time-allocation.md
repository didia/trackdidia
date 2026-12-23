# Time allocation ("Remplir ma journée")

Turns a day of RescueTime activity into proposed time entries per project and task. Nothing
is stored until the user presses **Confirmer**. The screen is `/temps` (nav "Mon temps",
personal and work profiles); the Today and History day views link to it with
**Remplir ma journée**, which starts the run for that date.

## Primary sources

| Concern | Source |
|---|---|
| Engine (pure): time zone, slots, signals, rules, history, heuristics, blocks, evaluation | `src/domain/time-allocation/` |
| RescueTime fetch, git commits, service (load, confirm, evaluate, purge), AI residue, redaction | `src/lib/time-allocation/` |
| Native git reader | `src-tauri/src/git_log.rs` |
| Stores (migration 51) | `src/lib/storage/time-allocation-sqlite-store.ts`, `time-allocation-memory-store.ts` |
| Screen and components | `src/pages/TimeAllocationPage.tsx`, `src/components/time-allocation/` |
| Settings card | `src/components/settings/TimeAllocationSection.tsx` |

## What the screen does

- **One day** (**Remplir ma journée**) or **a period** (**Remplir la période**, at most 31
  days, fetched one at a time; a failing day shows its error and a retry button without
  losing the others; a refused key stops the run).
- Per day: imported / proposed / to check / ignored / already confirmed / near-idle time,
  then **À vérifier** (time range, what was on screen, suggestion with its reason), totals per
  project, proposed blocks (reason, confidence, evidence: apps, sites, window titles, chat
  conversations, repositories, files, commits) and ignored runs.
- Each line can be corrected in one click (another project or task, or **Ignorer**). With
  **Toujours appliquer cette règle** ticked, the user picks what to match (the value is
  editable) and **Appliquer la règle** saves it. **Annuler mes corrections** drops the
  corrections of the preview, not the saved rules.
- **Confirmer** writes the blocks and the runs the user asked to ignore (correction or rule)
  as one batch. Review items and leisure the engine merely skipped are not written.
- Confirmed entries are listed per confirmation, each deletable, with
  **Annuler cette confirmation** for the whole batch.
- Rules can be disabled or deleted at the bottom of the page.
- Times are shown in the RescueTime account time zone (setting, `America/Toronto` by default).

## From the evening

The [prepared evening](daily-routines.md#prepared-evening) shows **Temps de la journée** when a
RescueTime key is set (`src/components/evening/DayTime.tsx`): the day is loaded and the engine run as
on this screen, **without AI**, and shown as minutes per project (confirmed entries plus proposed
blocks, `dayTotalsByProject`), the proposed time it is not sure of and the time left to check.
**Confirmer les blocs sûrs** writes only the blocks where every slot with activity is `high` confidence
evidence for the project (`certain`; a block's own confidence is only its most common one), as one batch
that can be undone there or here; it writes no ignored run. The rest stays on this screen. Nothing of this is sent to the [LLM bridge](llm-bridge.md), window titles
included.

## Data from RescueTime

One read-only request per day, through the shared transport (`fetchRescueTimeJson`, native
`provider_http_request` on desktop):

```text
GET https://www.rescuetime.com/anapi/data
  ?format=json&perspective=interval&resolution_time=minute&restrict_kind=document
  &restrict_begin=YYYY-MM-DD&restrict_end=YYYY-MM-DD
Authorization: Bearer {rescuetimeApiKey}
```

Columns are located by header name: `Date`, `Time Spent (seconds)`, `Number of People`,
`Activity`, `Document`, `Category`, `Productivity`. Errors are reduced to a code
(`auth`, `http` + status, `timeout`, `invalid_response`, `network`): they never carry the key,
the URL or anything from the response body. Nothing is ever written to RescueTime.

`Date` is account-local wall time without an offset, resolved with `Intl` for the configured
zone. Spring forward: a skipped time shifts forward. Fall back: a repeated time takes the
earlier offset, and whatever exceeds one slot's 300 seconds goes to the later one. A day runs
from local midnight to the next one (23, 24 or 25 hours).

## Engine

Pure and deterministic (no clock, no randomness): the same inputs give the same proposal,
whatever the row order. The day is cut into 5-minute slots; a slot with less than 60 tracked
seconds is idle.

**Signals** per row: app, website, window title, Slack channel or Teams conversation, GitHub
repository, open file, meeting (Meet, Zoom, Teams), and whether the tool is generic (Claude,
T3 Code, Codex, ChatGPT, terminals, an editor without a recognised workspace).

**Per slot, strict priority:**

1. A confirmed entry: the slot is excluded.
2. A correction made in the preview.
3. Leisure or rule-ignored time covering more than half the slot: ignored. Leisure comes from
   the RescueTime category and a list of video, social, music, sport, shopping, banking and
   news sites (AWS consoles and developer or business portals excepted). Meetings are never
   leisure. A rule or a correction overrides it; history does not.
4. **Rules** (`app`, `domain` including subdomains, `title` contains, `channel`, `repo`,
   `file`). When several match a row: title, file, channel, repo, domain, app; then the
   longest pattern. A rule whose project no longer exists is skipped.
5. **History** of confirmed entries from other days (180 days back to today): the most
   specific signal with history decides; it needs at least half of that signal's time on one
   target. Generic apps and sites (browsers, editors, Slack, Gmail, GitHub, Claude...) and
   very common file names teach nothing.
6. **Heuristics:** a Pomodoro covering half the slot (high); a repository named like a project;
   a project title or channel name; words from the titles and notes of the tasks scheduled,
   completed or worked on that day (a word shared by two projects is discarded); and, only when
   generic tools are at least half of the slot, the user's git commits authored from 30
   minutes before to 15 minutes after the slot start.
7. **Neighbours** within 30 minutes that have their own evidence (or are confirmed), with a
   decaying weight, never transitively. Medium confidence only when the same project is found
   on both sides and at least one of those slots is confirmed or itself high or medium: a
   neighbour is never more confident than its strongest source.
8. **AI suggestions** (opt-in, below), only for what is left or has a weak neighbour.

**Modes.** A day older than `timeAllocationRecentDays` (7) is *past*: best effort, low
confidence included. A *recent* day assigns only high and medium; the rest goes to
**À vérifier** with its suggestion.

**Blocks.** Adjacent slots of one project merge; the task is kept when the slots naming one
agree, and one disagreement anywhere in the block leaves the project only. A task you picked by
hand is never merged away: time naming another task stays in its own block. The suggestion of a
run to check follows the same rule. Holes of at most 10 minutes between blocks of the same project are filled, never over
ignored, confirmed or other-project time. A block under 10 minutes without high-confidence
evidence returns to **À vérifier**. Blocks are aligned on 5 minutes, never overlap each other
or a confirmed entry. A block shows every reason with its minutes; its confidence is that of
most of its evidence.

**Reconciliation.** Imported seconds always equal proposed + to check + ignored + confirmed +
near-idle. A project total is the duration of its blocks (what will be written, filled holes
included) shown next to the seconds actually measured inside them.

## Evaluation bench

**Évaluer le moteur** replays the engine on the 14 most recent confirmed days (within 120
days), in best-effort mode, without those days' entries (neither as history nor as blocked
time), re-fetching RescueTime for each. Agreement is the share of confirmed 5-minute slots for
which the engine picks the same project, "ignored" counting as its own class; unassigned
counts as a disagreement. Time the engine proposes outside confirmed slots is not measured,
and rules created from those days' corrections do count in its favour. Target: 80 %.

## Storage

Migration 51 adds two **device-local** tables (never synced, covered by `VACUUM INTO`
backups): `time_entries` (account-zone `date`, UTC `start_at` / `end_at`, project, task,
`kind` work or ignored, reason, confidence, `signals_json`, `evidence_json`, `batch_id`) and
`time_allocation_rules`. Proposals are never stored, which is why re-running a day cannot
duplicate or alter anything. `confirmTimeEntries` runs in one write transaction and rejects
the whole batch on any overlap (`time_entry_overlap`). Entries are independent of Pomodoro
sessions and do not change daily metrics.

When multi-device sync merges two projects or tasks under one id, the local entries and rules
are re-pointed to the surviving id.

## Settings

All device-local:

| Setting | Default | Meaning |
|---|---|---|
| `timeAllocationTimeZone` | `America/Toronto` | RescueTime account zone |
| `timeAllocationRecentDays` | 7 | Days handled cautiously (0 to 365) |
| `timeAllocationEvidenceRetentionDays` | 30 | How long window titles stay on an entry; 0 never stores them |
| `timeAllocationGitRepos` | empty | Absolute paths of local repositories |
| `timeAllocationAiEnabled` | off | AI opt-in |

The API key is the existing `rescuetimeApiKey`. A work-profile device has no RescueTime
section, so this card offers the key field there.

## Git commits

`git_log_commits` runs the `git` binary with fixed arguments and no shell, only on absolute
directories containing `.git`, with signature verification, fsmonitor, pager and lazy fetch
switched off, a 10-second timeout and a 2 MB output cap. It returns, for commits whose author
email equals the repository's `user.email`: repository name, `owner/name` when `origin` is on
GitHub (never the remote URL), author time and subject. An unreadable repository is reported
on the day and does not block it. Browser preview reads no commits.

## AI residue (opt-in)

The button appears only when `timeAllocationAiEnabled` and `aiEnabled` are on, a
[provider is ready](ai-settings-and-privacy.md#who-answers) and the payload scope is not `metrics` (note that `metrics_and_structure` allows it). It sends
the **À vérifier** runs with no suggestion or only a weak neighbour (at most 40), with open
project names and ids, and per run: apps, sites, repositories, files, channel names and window
titles. Titles and names are passed through `redactText` (emails, URL queries, fragments and
id-like path segments, home folder names, long numbers and tokens, phone-like groups,
`@mentions`). For anything that may be a private conversation (direct messages, Slack or Teams
titles not marked as a channel, messaging apps), the title is replaced and the channel,
repository, file and any site read in an app's title are left out. **Names written as free
words elsewhere, for instance in an email subject or a document title, are not masked.**
Answers are validated against the sent ids and projects, count as low-confidence suggestions,
never hide time by themselves, and neither the payload nor the answer is persisted.

## Privacy

- The RescueTime key stays in the local settings row, travels only in the `Authorization`
  header, and is absent from errors, logs, proposals and the new tables.
- Window titles live in memory during a preview and in `evidence_json` for the retention
  period (purged at startup, on a new day, on a settings change and on confirm).
- On a confirmed entry, window titles are stored in `evidence_json` only. With a retention of
  0 they are never written.
- What outlives the retention period: signal keys (apps, sites, repository and file names,
  names of channels marked as such), the reason detail (rule pattern, signal key, project or
  Pomodoro task title, repository) and the rule patterns the user saved.
- For a possibly private conversation (see **AI residue**), the signal key is
  `channel:private:<hash>` of the name, the reason detail is `conversation privée`, and no
  repository or title-borne site is kept from its title. The hash lets history learn without
  storing the name. It is a pseudonym, not encryption: someone who guesses a name can check it.
- A title rule is recorded on entries as `title`, and a keyword match as `mots-clés`; the
  pattern and the words are shown in the preview only. A saved rule keeps its pattern as
  typed, including a title or a person's name.
- Backups contain these tables like the rest of the database; an older backup keeps the titles
  it was made with.

## Limits

- Entries and rules stay on the device that made them; they are not synced.
- No Harvest or other export.
- Browser preview persists nothing, reads no commits, and RescueTime may refuse the browser
  request (CORS).
- Signal extraction relies on the title formats of the apps; an unrecognised format only means
  less evidence.
