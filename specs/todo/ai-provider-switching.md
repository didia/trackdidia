# Spec: switch AI provider (Claude, ChatGPT, OpenRouter)

**Status:** approved (#388), in progress. See [Build order](#build-order).
**Scope:** every in-app AI call on the `personal` profile, desktop only for Claude and ChatGPT.
**Related:** [assistant-driven.md](assistant-driven.md) is the other direction (your Claude client calls
TrackDidia). This plan is TrackDidia calling a model. They share only the CLI findings below.

## Outcome

You choose who answers: **Claude** or **ChatGPT** through the subscription you already pay for, or
**OpenRouter** with its key. Switching is one click, from Settings or from any AI card:

- It applies to the next request. No Save button, no restart, nothing to type again.
- Each provider remembers its own model and sign-in, so switching back restores exactly what you had.
- Answers already on screen stay. Switching alone never triggers a new call.
- When a provider fails or hits its limit, the card says why and offers "Réessayer avec …".
- With no change from you, the app behaves as it does today, on OpenRouter.

## How it works

TrackDidia starts the official command-line tool already installed and signed in on the Mac, sends one
request, reads one answer, and the tool exits. This is how desktop clients such as T3 Code use a
subscription.

```text
coach, reviews, goals, verse, finance, time allocation
                       │
             AI gateway (TypeScript)      picks the provider from settings
        ┌──────────────┼──────────────┐
   OpenRouter        Claude        ChatGPT
   HTTPS + key       `claude -p`   `codex exec`
   (as today)        └── ai_cli.rs (Rust): fixed arguments, no tools ──┘
```

TrackDidia never reads, stores or forwards a Claude or ChatGPT token, and never shows a login form for
them. You sign in with `claude` or `codex` yourself.

## Decisions this plan asks you to approve

| # | Decision | Why |
|---|---|---|
| 1 | **Use the official tools, not the subscription's private tokens.** | Anthropic does not let apps offer Claude.ai login or handle its tokens |
| 2 | **One active provider for the whole app,** with one model per provider. Existing per-surface models keep applying to OpenRouter only. | One thing to switch. Per-feature providers can come later |
| 3 | **Never change provider automatically.** A failure offers a button. | Your journal and finances must not reach another company, or a paid key, without your click |
| 4 | **The tools run closed:** no files, shell, web, MCP servers or saved session. If that cannot be guaranteed, the call is refused. | Prompts contain text written by others (merchants, window titles, invoices) |
| 5 | **The choice stays on each computer** and is not synced. | It depends on what is installed and signed in there |
| 6 | **Personal use only.** Read the providers' terms again before giving the app to anyone else. | See [Terms](#terms) |
| 7 | **Defaults: `claude-opus-5-6` for Claude, Codex's own default for ChatGPT, low effort for both.** Sonnet and smaller GPT models are in the list. | Opus is what you asked for, but it uses a plan's limits faster |

## What was tested

On 2026-12-22, macOS, `claude` 2.1.354 and `codex` 0.179.0, both signed in with a subscription, invented
data only. Times are single runs, not benchmarks.

| Test | Claude | ChatGPT (Codex) |
|---|---|---|
| Short coach-like prompt | about 4 s | 12 s with the default model, 5 to 6 s with `gpt-6-luna` |
| Review-sized prompt (27,000 characters) | 13 s | 18 to 19 s |
| Valid JSON from the prompt alone | Yes | Yes |
| Image input | Yes, inline | Yes, from a file |
| Own overhead on a short prompt, closed setup | Under 1,200 tokens | About 6,600 tokens |
| Unknown model | Exit 1, JSON with status 404 | Exit 1, `turn.failed` event |
| Signed out | Exit 1, "Not logged in" | `login status` exits 1 |

Findings that shape the design:

1. **A "read-only" Codex can still read your files.** With the default `read-only` sandbox it opened a test
   file outside its working folder. With the features in [Closed setup](#closed-setup) off, it could not
   read a text file, open an image or reach a web page.
2. **Claude needs `USER` in its environment.** Without it, a signed-in Mac reports "Not logged in".
3. **An app opened from the Finder has a minimal `PATH`,** so the tools must be found by full path.
4. **The current 20-second timeout is too short** for ChatGPT on reviews.
5. **Codex rejects an unknown feature name.** A renamed option therefore stops the call instead of silently
   reopening access. `unified_exec` still reports `true` when disabled, so it cannot serve as a check.

Not tested yet: a start from the installed TrackDidia app (Keychain access may prompt), real plan-limit
errors, and Windows or Linux.

## Design

### Settings

| Key | Values | Default |
|---|---|---|
| `aiProvider` | `openrouter`, `claude`, `chatgpt` | `openrouter` |
| `aiClaudeModel` | model id | `claude-opus-5-6` |
| `aiChatgptModel` | model id, empty for Codex's default | empty |

All three are `device` in `SETTINGS_REGISTRY`, and unknown values normalize to the default. Settings are one
JSON row, so no migration is needed. `aiApiKey`, `aiBaseUrl`, `aiModel` and `aiSurfaceModels` keep their
meaning for OpenRouter and are never cleared by a switch.

### One gateway

Today eight places create `OpenRouterProvider`, and three features call `chatCompletion` directly
(`finance-statement-extraction.ts`, `finance-invoice-split.ts`, `time-allocation/ai-residue.ts`). Sixteen
files decide that AI is ready by testing `aiApiKey`. All of that moves behind `src/lib/ai/gateway/`:

```ts
type AiProviderId = "openrouter" | "claude" | "chatgpt";

interface AiTextRequest {
  settings: AppSettings;
  surface: AiSurface | "time_allocation";
  system: string;
  user: string | ChatContentPart[];
  temperature: number; // OpenRouter only
  maxTokens: number;   // OpenRouter only: the tools have no equivalent option
}

generateText(request: AiTextRequest, override?: AiProviderId): Promise<AiTextResult>;
isAiConfigured(settings: AppSettings): boolean;
```

- `isAiConfigured` is the only readiness rule: AI on, plus a key for OpenRouter, or the desktop app for the
  other two. Payload-scope and feature opt-ins stay where they are, on top of it.
- The prompts, validators, single repair attempt and local fallback do not change.
- The provider is read once per request. A switch during a call affects the next one, and a repair attempt
  stays with the provider that started.
- Claude and ChatGPT get a 120-second limit. OpenRouter keeps `aiTimeoutMs`.
- Code fences around JSON are removed in the gateway for all providers.

### Native runner

`src-tauri/src/ai_cli.rs`, modelled on `git_log.rs`. The web view can choose a provider, a model and the
prompt, never a program, an argument or a path.

| Command | Does |
|---|---|
| `ai_cli_status(provider)` | Installed, version, signed in. Makes no model call |
| `ai_cli_models(provider)` | Codex: visible entries of `codex debug models`. Claude: a short list in the app |
| `ai_cli_run(request)` | One closed request, returns text, model and token counts |

- **Finding the tool:** `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, in that order. No shell and
  no custom path in the first version.
- **Environment:** cleared, then only `HOME`, `USER`, `TMPDIR` and a minimal `PATH`. API-key variables are
  never passed, so a call cannot move from the subscription to a paid key.
- **Input:** through stdin. Command arguments are visible to other programs, so prompts never go there.
  Claude's system prompt and Codex's images use files readable only by you, in a private temporary folder
  that is deleted after the call, including on failure.
- **Limits:** model id checked against `[A-Za-z0-9._-]`, one call at a time per provider, 8 MB in, 2 MB
  out, and the whole process group is killed on timeout or when the app quits.

### Closed setup

```text
claude -p --safe-mode --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence
  --input-format stream-json --output-format stream-json --verbose
  --system-prompt-file <private file> --model <id> --effort low

codex exec --ephemeral --ignore-user-config --ignore-rules --skip-git-repo-check
  -s read-only --json --no-subagents
  --disable <each of: shell_tool unified_exec apps plugins goals sleep_tool browser_use
             browser_use_external computer_use image_generation view_image code_mode_host>
  -c web_search="disabled" -c approval_policy="never"
  -c model_reasoning_effort="low" -c cli_auth_credentials_store="file" [-m <id>] [-i <private file>] -
```

Both start in an empty private folder. The runner then checks, and refuses the answer if a check fails:

- **Both, before any input is sent:** the tool is signed in with a personal subscription (Claude Pro or Max,
  or a personal ChatGPT plan), and no administrator's configuration is installed. Codex's plan comes from
  `account/read` on `codex app-server`, because `codex login status` does not tell a work account from a
  personal one. `forced_login_method` is not used, because it signs out a login that does not match.

- **Claude:** the `init` event must list no tools and no MCP servers, and report no API key source. A tool
  request in an answer is refused.
- **Codex:** `codex features list` with the same options must report each feature off, except
  `unified_exec`, once per installed version. During a call, any command, file, MCP or web event kills it.
  A bare `tool_call` that did nothing was seen in testing and is not by itself a failure, and neither is a
  `todo_list`, which only holds notes.

### Switching

- **Settings → Paramètres IA:** three choices at the top, each with its state ("Prêt", "Non installé", "Non
  connecté", "Clé manquante") and its own model. Choosing one saves only that field, immediately, even when
  other fields have unsaved edits. Below, only the active provider's fields are shown.
- **On AI cards:** the source label names the provider ("IA · Claude") and opens the same three choices. A
  provider that is not ready is shown with its reason and a link to Settings.
- **"Tester":** one short request with invented text, only when clicked.
- **Under each choice:** where the data goes (Anthropic, OpenAI, or OpenRouter and the model's host).
- Browser preview shows Claude and ChatGPT as desktop only. The work profile still has no AI section.

### Failures

| Cause | Message says | Offers |
|---|---|---|
| Tool missing | Not installed on this computer | Install instructions, another provider |
| Signed out | Sign in with `claude` or `codex login` in the Terminal | Check again, another provider |
| Plan limit | Limit reached, with the reset time only if the tool gives one | Another provider |
| Model refused | Model not available on this account | Choose a model |
| Closed-setup check failed | This version of the tool is not supported yet | Another provider |
| Timeout or unreadable answer | As today | Retry, another provider |

- "Réessayer avec …" runs that one request elsewhere and leaves the setting alone.
- After a plan limit, automatic calls to that provider pause until its reset time, or one hour. A click on
  Régénérer still tries. The local brief shows meanwhile, as it does today.
- Errors reach the interface as codes with French text. Logs keep the code, never the prompt or the answer.

### Saved answers and usage

- **Cache:** OpenRouter's coach fingerprint stays byte-identical, so the upgrade itself causes no new calls.
  The other providers use their name and model. Surfaces that do not include the model in their hash today
  still do not, so a stored review survives a switch until you regenerate it.
- **History:** `ai_messages.model` stores `claude:<id>` or `chatgpt:<id>`. Older rows and OpenRouter keep
  their plain id. This needs no migration and syncs with laptops on an older version.
- **Usage screen:** calls and tokens per provider. The cost estimate counts OpenRouter only. Subscription
  use is shown as "inclus dans l'abonnement".

## Build order

Each slice is one pull request and leaves the app working.

| Slice | State |
|---|---|
| 1. One gateway | Shipped. Fence removal moves to slice 3, so this slice changes no behaviour |
| 2. Native runner | Shipped. The closed setup passed its independent review |
| 3. Claude and the switch | Shipped. It works with Claude in the installed app |
| 4. ChatGPT | Shipped. It works with ChatGPT in the installed app |
| 5. Switch from the cards | Shipped. Not yet checked in the installed app |

### 1. One gateway, no visible change (M)

Add the gateway, move the eight providers, three direct callers and all readiness checks to it.

**Tests:** existing AI tests and prompt snapshots pass unchanged; the request sent to OpenRouter is
identical for every surface; the coach fingerprint is identical.
**Done when** nothing outside `gateway/` calls `chatCompletion` or uses `aiApiKey` to decide readiness
(Settings and storage excepted).

### 2. Native runner (L)

`ai_cli.rs` with status, models and run for both tools. No interface.

**First, before the rest:** start both tools from an installed build opened from the Finder, and confirm
sign-in works without repeated Keychain prompts. If it fails, stop and revisit decision 1.

**Tests, with fake tools:** arguments and environment exactly as above; no API-key variable passed; hostile
model ids refused; slow, huge, invalid and crashing output; process group killed; temporary files removed;
Claude reporting a tool, Codex reporting a feature on, and Codex emitting a command event all refused.
**Manual check, repeated when a tool's major version changes:** ask each real tool to read a test file,
open an image and visit a page. All three must fail.
**Done when** the checks pass and an independent review approves the closed setup.

Results on 2026-12-22 (macOS, Claude Code 2.1.354, codex-cli 0.179.0):

- The fake-tool tests pass.
- The manual check passes for both tools: each was asked to read a test file, name the colour of a test image
  and open a web page, and could do none of them. It is the ignored test
  `real_tools_cannot_read_files_open_images_or_reach_the_web`:
  `cargo test --manifest-path src-tauri/Cargo.toml real_tools -- --ignored --nocapture` (it uses a little of
  both plans).
- The Finder start was checked with a throwaway app bundle, not with an installed TrackDidia build: both tools
  were signed in and answered, with no prompt. Repeat it with the installed app in slice 3.

### 3. Claude and the switch (L)

The settings, the Settings screen, the Claude provider, the failure messages and the pause after a limit.

**Tests:** switch away and back keeps every field; saving the provider leaves unsaved edits alone; a switch
makes no call; a switch mid-request does not mix providers; each failure shows its message; preview and
work profile.
**Done when** the coach, the reviews, finance (including an invoice image) and time allocation work with
Claude in the installed app.

Choices made while building it:

- The usage card already leaves subscription tokens out of the cost estimate, so it is never wrong between
  this slice and slice 5, which adds usage per provider.
- The pause after a limit is kept in memory.
- The ChatGPT choice and its model list are not shown until slice 4.

### 4. ChatGPT (M)

The Codex provider, its model list and its image files, on the same screens.

**Done when** the same list as slice 3 works with ChatGPT, and switching among the three takes one click.

### 5. Switch from the cards (M)

The provider menu on AI cards, "Réessayer avec …", and usage per provider.

**Tests:** the retry uses the chosen provider once and leaves the setting unchanged; keyboard and screen
reader use of the menu; subscription tokens never enter the cost estimate.
**Done when** a full day can be done without opening Settings to change provider.

Choices made while building it:

- The choices open inside the card rather than in a floating menu, which the cards' blur would cover.
- A failed close pulse or review summary is not stored as an answer, so reloading the card after a
  switch would have called the new provider. Automatic loads follow a short list of settings and
  keep the provider they started with.
- "Réessayer avec …" is on the six AI cards only, not on finance import, invoice split or time allocation.

Slices 1 and 2 can be built in parallel. Then 3, 4, 5.

## Rules for every slice

- `npm run verify`, plus `cargo check` and `clippy` when Rust changes.
- New settings are classified in the sync registry in the same pull request.
- No real journal, task, merchant, amount or account detail in fixtures, logs, screenshots or pull requests.
  **This repository is public.** Automated tests never call a real provider.
- Update [docs/ai-settings-and-privacy.md](../../docs/ai-settings-and-privacy.md) and its log with what
  shipped. Slice 2 also updates [docs/architecture.md](../../docs/architecture.md), and slice 3
  [docs/multi-device-sync.md](../../docs/multi-device-sync.md),
  [docs/finance.md](../../docs/finance.md) and [docs/time-allocation.md](../../docs/time-allocation.md).

## Main risks

| Risk | Answer |
|---|---|
| A tool update changes its options | Unknown options fail the call, the message says so, and OpenRouter stays one click away |
| A tool update opens a new kind of access | The checks in [Closed setup](#closed-setup) and the repeated manual check. Residual risk: a new Codex tool that emits no known event |
| Coach calls use up the plan you also code with | Low effort, smaller models in the list, the pause after a limit, usage per provider |
| Consumer plans have their own data and training settings | Settings names the recipient and reminds you to check them. `aiPayloadScope` applies to all providers |
| A provider changes its terms | The gateway keeps each provider separate, so one can be removed alone |

## Terms

Checked on 2026-12-22. This is a reading of the public pages, not legal advice.

- **Claude:** `claude -p` draws from the plan's limits when signed in with it. Developers building products
  are told to use API keys, and may not offer Claude.ai login or route requests through users' plans. Running
  your own signed-in, unmodified tool for yourself appears to fit "ordinary, individual usage".
- **ChatGPT:** `codex exec` reuses the saved sign-in, though API keys are the recommended default for
  automation.

## Not in this plan

- **Direct ChatGPT sign-in.** OpenAI has a preview that lets open-source and locally hosted apps call its API
  on a user's plan. It would avoid Codex, its overhead and its tools. It is still a preview, its pages do not
  confirm JSON output, and this repository has no open-source licence. Worth another look after slice 4,
  since the app already has the sign-in and vault parts.
- A different provider per feature, streaming answers, and direct Anthropic or OpenAI API keys.

## Sources outside the repository

- [Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
- [Claude Code: legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- [Codex: non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode.md)
- [Sign in with ChatGPT: open-source apps](https://developers.openai.com/siwc/token-sharing-open-source) and
  its [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
