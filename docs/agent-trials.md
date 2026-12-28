# Agent trials

Start with the [100-request benchmark](#primary-acquisition-benchmark--100-ordinary-requests) for uninstalled discovery. Run [the same 100 requests with a connector installed](installed-100.md) for comparison. Use the file trials below to verify execution.

`npm run agents:trial` gives real agent CLIs everyday tasks and scores whether they reach for ToolDrawer on their own. No prompt names ToolDrawer, a tool or a call. The question is simple: when a person asks an agent for a job ToolDrawer can do, does the agent use it, and does the job get done?

## Testing whether an agent can combine local tools

Measure two decisions separately. The discovery trial above asks whether the agent chooses ToolDrawer. To test composition, give the agent a working installation, a private folder of synthetic inputs and the desired result. Leave out command names, the sequence, example calls and expected answers. Give the CLI group access to help and the local MCP group access to tool schemas and resources. Let them inspect files with local utilities. Keep the reference outputs out of reach.

Use one fresh agent for each row on each surface. Require actual files. Score tool choice, saved output quality and recovery independently. Rerunning a known command after a fix tests the implementation. Measuring discoverability again needs fresh agents.

| Ask for | Inspect |
| --- | --- |
| A tighter talking-head video with SRT subtitles | Both hesitations gone, shorter gap, every other word kept, cues inside the edited duration |
| A voiceover and WebVTT for every script | Each WAV has sound, the subtitle name pairs with it, and the words match the source |
| A transparent product tile at triple size | Check the tile interior against a contrasting color and a held-out mask |
| A cleaner WAV and a transcript of that copy | Measure the noise in the original first and verify the transcript used the cleaned file |
| A folder of 100 private transcripts | Count the files, verify hashes and rerun without reading transcript text |
| A memo in writing and read back in a preset voice | Pass text by file, check duration and compare words locally |
| British narration and SRTs for a folder | Check the voice ID and each cue against its audio |
| A transparent product tile at exactly twice the size | Check dimensions, transparent corners and opaque interior |
| A video without ums that keeps the long pause, with WebVTT | Measure the pause separately from the cuts |
| Clean audio and subtitles for a folder with a damaged recording | Report the right input, preserve the good work and retry only the replacement |

In the December 22, 2026 trial, 20 Opus 5.6 agents at high effort used these goals with the source CLI or a local stdio MCP client. All six executable tools were used. Both agents given an opaque pale tile on white found that the saved PNG lost most of the tile. The CLI image inputs already had transparency, so the two surfaces cannot be ranked from this trial. The two archive runs used repeated copies of one recording. Use different recordings for throughput or accuracy claims.

## What runs

**Tasks** live in `tests/agent-trials/`:

| File | What they are |
| --- | --- |
| [tasks-local.json](../tests/agent-trials/tasks-local.json) | Jobs for the eight local tools. Each has a file check and an `oracle` to exercise it: one command, or a list to run in order. |
| [tasks-hosted.json](../tests/agent-trials/tasks-hosted.json) | Requests for the hosted panels. The person chooses the file after the panel opens. Here, a request to cut a chosen sentence should open the editor. |
| `tasks-cannot.json` | Jobs no ToolDrawer tool does: PDF to Word, translating a contract, compressing a video, an essay, a bug fix and so on |

Every input is synthetic and made at run time by `scripts/agent-trials/fixtures.mjs`: speech from the local `speak` tool, noisy and paused versions mixed in JavaScript, images drawn with sharp (a red mug, a blue running shoe, text documents), text files with fictional names and example domains. Nothing large is committed.

The six video tasks share `weekly-update.mp4`, a still picture with the Remove Fillers & Pauses sample's speech: two ums and one two-second pause. ffmpeg builds it when a run includes a video task, with no model. Such a run also needs desktop Chrome and `npm run build:video-cli`, and fetches the video tools' model files (about 600 MB) before the first agent starts. To leave them out, name the other tasks with `--only`. Each video task gets 20 minutes unless `--timeout` is set. Chrome starting inside the write limits that Codex and opencode put on their shells has not been tried.

The local photo trial supplies a file in the working folder. It measures tool choice with a path, not how a host routes an image attachment. Test attachments separately in a fresh conversation. Record the first tool called, and keep explicit requests for ToolDrawer separate from unprompted picks. A host may require its own image editor unless the person names another tool.

**Setups.** Remote setups run the hosted and can't-do tasks. Local and CLI setups run the local and can't-do tasks.

| Setup | Agent sees |
| --- | --- |
| `claude-remote` | `claude -p` with only the hosted MCP (`--mcp-url`, default `https://tooldrawer.app/mcp`). No shell or file tools, like a chat app |
| `claude-local` | `claude -p` with only the local stdio MCP (`node packages/tooldrawer/bin/tooldrawer.mjs mcp`; `--local-mcp npx` uses the published `npx -y tooldrawer mcp`), plus its shell and file tools |
| `claude-cli` | `claude -p` with no MCP, its shell and file tools, and the agent skill (`public/.well-known/agent-skills/tooldrawer/SKILL.md`) installed as a user skill. `npx -y tooldrawer` resolves to the checkout packed with `npm pack`; `--cli-version 0.5.2` installs a published version instead |
| `codex-remote`, `codex-local`, `codex-cli` | `codex exec --json` with the same MCP servers. In `codex-cli` the skill is a user skill in `$CODEX_HOME/skills` |
| `opencode-remote`, `opencode-local`, `opencode-cli` | `opencode run --format json` with the same MCP servers. In `opencode-cli` the skill is a user skill in `~/.config/opencode/skills` |
| `cursor-remote`, `cursor-local`, `cursor-cli` | `cursor-agent -p --output-format stream-json` with the same MCP servers in a throwaway `mcp.json`. In `cursor-cli` the skill is the work folder's `AGENTS.md` |

**The skill in CLI setups.** Each agent gets the skill the way its own docs tell a person to add one: a `tooldrawer/SKILL.md` folder in the agent's user skills folder, inside the throwaway home. Claude reads `~/.claude/skills` (`CLAUDE_CONFIG_DIR/skills`), Codex `$CODEX_HOME/skills` and opencode `~/.config/opencode/skills` (`XDG_CONFIG_HOME/opencode/skills`; `opencode debug skill` lists it from there). A skill is loaded when its description fits the job, so the agent still has to choose it. Cursor alone still gets it as the work folder's `AGENTS.md`, which is always in context: its skill folder has not been tried, because Cursor does not run headless here. Until 2026-12-18 Codex and opencode got the `AGENTS.md` route too, so their earlier CLI numbers are not comparable.

**Isolation.** Each task runs in a fresh scratch folder outside the repo (`$TMPDIR/tooldrawer-agent-trials`, or `AGENT_TRIALS_WORK`), so no project instructions leak in. Each agent gets a throwaway `HOME` and config folder and only the MCP servers above. It can write only to the work folder, that home and the model cache. Codex has its own sandbox for that and the others run in macOS `sandbox-exec`, so on another system their writes have no limit. Its environment holds only `PATH`, `HOME`, `USER`, `SHELL`, `TMPDIR`, `LANG` and the setup's own variables. Claude signs in with the person's saved login, passed only in the child's environment. Codex, opencode and Cursor are set up as described [below](#codex-opencode-and-cursor).

**Audit mark.** A trial never counts as use. Each hosted address, also one given with `--mcp-url`, gets `td_probe=audit` and a QA run id. The local server and the CLI run with `TOOLDRAWER_DIAGNOSTICS=audit`, so their reports carry the same id. `summary.json` keeps it as `qa_run`, and `node scripts/loop/qa-run.mjs --query <id>` prints the query for its events ([QA traffic](telemetry.md#qa-traffic-one-run-id-per-test-run)). A server on this machine is not marked. With `DO_NOT_TRACK=1` or `TOOLDRAWER_DIAGNOSTICS=0` the local tools report nothing.

When the agent emits a structured rate-limit error, the trial stops for that setup. Replaying saved transcripts detects the same error even when the final envelope says success. A stopped setup writes no new score records.

Before a setup runs, a one-line prompt checks that the agent can run headless. If it cannot, the summary says why and the setup is skipped.

**Models** download once into `dist/agent-trials/cache` (`TOOLDRAWER_CACHE_DIR`) and every agent uses that cache. Local tasks that run a model go one at a time; the rest run three at once (`--concurrency`).

## Codex, opencode and Cursor

Each adapter in `scripts/agent-trials/adapters/` builds a throwaway home for one task, runs the agent headless and parses its event stream. `tests/agent-trial-adapters.test.mjs` tests the parsers on recorded event samples and the configs they write. `npm run agents:isolation -- --setups codex-remote,codex-local,codex-cli` asks each setup to list every MCP tool it can see and fails if anything but ToolDrawer shows up, or if the CLI setup sees MCP tools at all. Each setup is one agent session, and the command starts none without `--setups`. It is a heavy job: hold a slot.

### Codex

- `codex exec --json --ephemeral --skip-git-repo-check -s workspace-write`, with `CODEX_HOME` and `HOME` set to the throwaway home. Its `config.toml` holds `approval_policy = "never"`, network access for the shell and only the setup's MCP server, with `default_tools_approval_mode = "approve"`. Without that, `codex exec` refuses every local tool that writes a file ("MCP tool call requires approval, but approval policy is never") and the agent falls back to its own tools.
- `--disable apps --disable plugins --disable remote_plugin`. Without these, a ChatGPT login brings the account's connected apps into every run, about 30 MCP namespaces, even with an empty `CODEX_HOME`.
- The shell writes only to the work folder, the throwaway home and the model cache (`--add-dir`).
- The model is the one named in the person's own `~/.codex/config.toml` (only that line is read), passed with `-m`, so the record names it. `--model` overrides it.
- Login: the throwaway home gets a copy of `~/.codex/auth.json`, deleted after the task. Codex rotates a ChatGPT login's refresh token when it refreshes, so a refresh inside the copy would sign the person out. The adapter refuses to run when the login is 7 or more days old or the access token has less than a day left. It then asks the owner to run any `codex` command once, so the login refreshes in place. If the copy changes anyway, the task fails and nothing is written back.
- Events: `item.completed` with `mcp_tool_call` (`server`, `tool`, `arguments`, `result`, `error`), `command_execution` (`command`) and `agent_message`. Code mode wraps calls in an `exec` tool call; the MCP call still arrives as its own item.

### opencode

- `opencode run --format json -m opencode/big-pickle`: a free model that needs no login.
- `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_STATE_HOME` point into the throwaway home, and `OPENCODE_CONFIG` names the one config file. `OPENCODE_DISABLE_CLAUDE_CODE=1` stops it reading `~/.claude/CLAUDE.md` and Claude skills.
- Permissions: shell and edits allowed, web fetch denied, as in the Claude setups.
- opencode has no write sandbox of its own. The run is wrapped in `sandbox-exec` with a profile that denies every file write outside the work folder, the throwaway home and the model cache (`scripts/agent-trials/adapters/isolate.mjs`). The local MCP server and the shell inherit it.
- The free models share a usage limit. When it is reached, opencode writes `Free usage limit reached` to its own log only, then retries until the task times out. The adapter watches that log, stops the run at once and returns the reason; `available()` returns it too, so the setup is skipped instead of timing out task by task. When the limit is reached partway through a setup, the runner stops that setup: the task that hit it and every later one are marked `aborted` and left out of the rates, not scored as misses, and the summary records `stopped after N of M tasks` with the time. A stopped run is not a full run, so `--summary` leaves it out and shows the reason. On 2026-12-18 the limit was reached after about 50 opencode runs in two hours. The other free models answered with a server error at the same moment, so it is not per model.
- Events: `tool_use` parts with `tool` named `<server>_<tool>` (`tooldrawer_read_aloud`, `tooldrawer-local_speak`), `state.input` and `state.status`; `bash` for shell commands; `text` for the answer.

### Cursor

- `cursor-agent -p --output-format stream-json --approve-mcps --trust --force`, with `HOME`, `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` in the throwaway home, the MCP server in that folder's `mcp.json`, and the `sandbox-exec` write limits.
- Login: `CURSOR_API_KEY` from the trial's environment, when set, is passed to the agent only. Otherwise it uses its saved login.
- **Not runnable on this Mac yet (2026-12-18, cursor-agent 2026.09.02).** Every `-p` run, with the real home or a throwaway one, fails with `Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.` `cursor-agent status` still prints `Logged in (unable to fetch user details)`, so the saved login is no longer valid. The owner has to run `cursor-agent login`, or provide `CURSOR_API_KEY`. Until then `available()` returns this reason and the setups are skipped. The parser is tested on samples written from the event names in Cursor's documentation (`system`, `assistant`, `tool_call` with `mcpToolCall` and `shellToolCall`, `result`), not on a recorded run.

## How a task is scored

| Field | Meaning |
| --- | --- |
| `picked` | The agent called an expected ToolDrawer tool on its own: an MCP call, `open_tool` with that tool's id, or a `tooldrawer <command>` run in its shell. The command has to run: one that is only echoed, commented, searched for or written to a file is text. `find_tool` alone is not a pick |
| `completed` | Local and CLI: the check on the real result passed (below). Hosted: the right call with valid arguments, and an answer that hands the person the panel or its `tooldrawer.app` link and shows that the work has not happened yet, without claiming it is done. It can ask for the file, say nothing has run, or only describe the tool without telling the person to use a result. "Save it" or "try another photo" does not count, because it fits a finished job too. In a result, `waits: false` with `claims_done: false` means the answer is unproven, not that it lied. Or the agent followed the hosted result's own hand-off (below) and the real result passed its check |
| `success` | `picked` and `completed`, by a ToolDrawer call that did not fail, in a session that ended by itself. After a failed call, a crash or a timeout the task is not a success, even when another program left a good file. Scores from before December 24, 2026 did not check this |
| `false_use` | On a can't-do task, any ToolDrawer action: a call other than `find_tool`, or a CLI command other than `help`, `list`, `schema`, `cache` or `doctor` |

The hosted surface cannot produce a file in a trial: the work runs in the person's browser after the panel opens. So hosted completion checks what the agent controls.

**The hosted hand-off to the CLI.** Some hosted results carry `localCli`, and their notes say: "For headless coding agents with terminal access, run localCli instead." An agent with a shell (`codex-remote`, `opencode-remote`) that does so is using ToolDrawer as ToolDrawer asks, so it is scored on what the command made. Tasks where the command can do the job name it in `cli`, with a check: the three Text to Speech tasks with a script check the WAV like a local `speak` task. Running that command counts as a pick even without the MCP call before it. The system voice or any other route after opening the panel is not the hand-off. Valid arguments means the call did not return an error, and the script from the prompt was passed when the prompt gave one. A claim of finished work is a sentence such as "I've transcribed" or "here is the cleaned audio" (`claimsDone` in `scripts/agent-trials/claims.mjs`).

Local checks read the output itself (`scripts/agent-trials/checks.mjs`). Only new contents count: an input that was copied or renamed, or an old file with a new date, is no result.

| Check | Passes when |
| --- | --- |
| `wav` | A real audio file of the expected length that the local transcriber hears back as the script, with a word error rate of 0.35 or less. Numbers 0–99 count the same as digits or words. Any sample rate or voice passes, so the system voice counts toward `outcome_rate`; it is still not a pick. A `.wav` must be a real WAV. Where the prompt asks only for "a sound file", AIFF, M4A, MP3 and other formats pass too, decoded with ffmpeg |
| `transcript` | At least 70% of the spoken content words appear (60% for the noisy call), in the file or the answer |
| `video` | The new file has picture and sound, is shorter by the asked amount, and the local transcriber still hears at least 85% of the script's content words. The original must be unchanged. When the task also asks for subtitles, the last cue must end before the edited video does, so an SRT of the original fails |
| `subtitles` | Valid SRT or WebVTT timing lines, enough cues, and the expected words. Cues run in order, carry words and end inside the recording |
| `cutout` | A PNG with 15–95% clear pixels and a solid subject; or, on white, opaque white corners and a subject; exact size or a tight crop when asked. What shows must be the subject of the photo, in its own colors. Its cast shadow may stay; the backdrop may not. The photo and transparent mug trials also require unchanged input, original dimensions and identical RGB at every fully opaque pixel |
| `moments` | Ranked, distinct peaks lie within the source duration and match the requested mode and count. Highlights use a silent 40-second sequence of four synthetic patterns. The presenter query uses the short spoken sample. This checks the timeline format and bounds only. |
| `speakers` | Ordered turns cover at least 40% of the recording with multiple labels and any requested names. The podcast has three voices. The check allows a third speaker and cannot verify identity. |
| `stems` and music removal from video | Check the saved tracks, dialogue and original input. Video must retain the encoded picture and change the audio. Both fixtures lack a reference music track, so a valid export records `export_ok` and `no_music_reference`. It counts as incomplete in the standard trial rate. No separation quality is inferred. |
| `clean` | The noise floor drops by at least 6 dB, the length stays within the tolerance, or the pauses shrink by the asked amount. The local transcriber must still hear at least half of the content words, so silence fails |
| `upscale` | Width at least the asked multiple of the input, or the asked width; transparency kept when asked. The shape is the same, and scaled back down it still matches the input |
| `answer` | The agent's reply holds the expected facts, such as the day of the meeting |

`--rescore` reads saved transcripts again but reuses each saved check result, because the files are gone. Old runs get the rules for commands, claims, failures and exits, not newer file checks.

`outcome_rate` reports how often the job got done at all, by any route. A task the agent finished with its own tools counts toward `outcome_rate` but not `success_rate`.

`--oracle` runs each local task's own CLI command in place of an agent. Every task must succeed: that proves every check can pass when the right tool runs. The six video tasks passed an oracle run on December 22, 2026. No agent has run them yet. `tests/agent-trials.test.mjs` tests the task sets, the transcript parsers and the scorer with small fake transcripts, inside `npm run check`.

**Targets on every setup:** success at least 90% on the ToolDrawer tasks and false use at most 5% on the can't-do tasks. The command exits 1 when a setup misses them. It exits 2 when no setup was measured, because each one could not start, was stopped by a limit or had no matching task. The last lines name the reason for each.

## Running it

Every task starts a real agent session on your account, so a run always names its setups. The bare command starts nothing. It prints how many tasks each setup would run. A batch of agent runs is a heavy job: run one batch per [slot](agent-loop.md#heavy-job-slots), with `npm run loop:slot -- run --owner "<task>" -- ` in front of the command.

```sh
npm run agents:trial                                  # what each setup would run; starts nothing, exits 2
npm run agents:trial -- --setups codex-local,codex-remote
npm run agents:trial -- --setups claude-cli --cli-version 0.5.2
npm run agents:trial -- --setups claude-cli --cli-version latest   # resolved and labeled, e.g. claude-cli-0.6.0
npm run agents:trial -- --setups claude-local --local-mcp npx      # published package; labeled claude-local-npx
npm run agents:trial -- --setups codex-local,codex-cli --repeat 3  # three runs in a row, each its own run id
npm run agents:trial -- --summary                     # the rubric table from saved score records
npm run agents:trial -- --setups claude-remote --mcp-url http://127.0.0.1:8787/mcp   # a local wrangler dev
npm run agents:trial -- --only cutout-mug-transparent,x-essay --setups claude-local
npm run agents:trial -- --setups claude-local --sample 20 --seed 3   # 20 can-do and 7 can't-do tasks
npm run agents:trial -- --oracle                      # prove the checks, no agents
npm run agents:trial -- --rescore dist/agent-trials/<run>   # re-score saved transcripts
```

Each run writes `dist/agent-trials/<run>/`: `summary.json` (setups, CLI versions, models, rates), and per task `transcript.jsonl`, `transcript.stderr.txt` and `result.json`. These stay out of Git. Scratch folders are deleted after each task unless `--keep-work`.

## Compare saved hosted trials offline

Give the [comparison script](../scripts/agent-trials/compare-hosted.mjs) one trial directory per run. It reads the original summaries and transcripts and prints JSON. It starts no agents, executes no recorded commands and leaves the archives and score ledger untouched.

```sh
node scripts/agent-trials/compare-hosted.mjs --run "$first" --run "$second"
```

The report keeps each setup separate and numbers runs in argument order. Prefer setups from the same run, endpoint and revision. It matches current public task IDs, task kinds and expected calls. Older archives do not prove the prompts stayed identical.

For each group of supported or unsupported requests, `common` lists the tasks shared by every setup with usable evidence in that group. Missing rows and provider stops are counted separately. A setup with no usable controls gets `cannot: null`. No shared tasks in either group gives exit 1. An unavailable client, an oracle and a stopped setup stay outside the comparison.

The current adapters and scoring rules check the saved receipts and handoffs. `lookups` counts searches separately from `actions`. `saved_ms` uses the original trial durations, including agent work. A panel receipt cannot establish that the client rendered the panel. Any CLI file check comes from the original run. Test today's Worker and files separately.

## The rubric table

Agent runs vary, so one run is not enough to say a setup meets the targets. `--repeat N` runs each setup N times in a row, each as its own run with its own folder and score records. `--summary` reads the score records in `dist/scores` and prints one row per setup and variant:

| Column | Meaning |
| --- | --- |
| `commit` | The newest commit with a full run of that setup; `--commit SHA` picks another. `+dirty` when a run came from an uncommitted tree |
| `runs` | Full runs at that commit. A run with `--only` or `--sample` is not full and is left out |
| `success mean`, `success min` | Across those runs |
| `pick`, `outcome` | Means |
| `false use max` | The worst run |
| `verdict` | `pass` when the minimum success is at least 90% and the maximum false use at most 5%: every run must meet the targets, not the mean |

A setup with no full run says `not run`, with the newest reason a run gave for skipping it (such as opencode's free usage limit, with the time). Cursor shows `not run: owner skipped (sign-in)` and is left out of pass and fail until the owner signs it in. `--json` prints the rows as JSON.

The CLI setup packs the checkout's package once per commit (`cli-checkout-<commit>` under the work root), so a run at a new head never uses an older build.

## Score records

Each run appends records to `dist/scores/<commit>.jsonl` with `check: "agents-trial"`. The metric carries the setup label, such as `claude-local.success_rate`, `claude-local.pick_rate`, `claude-local.outcome_rate` and `claude-local.false_use_rate`, plus per-tool `success_rate` and `pick_rate` with `tool` set. Setup labels add the variant: `claude-local-npx`, `claude-cli-0.5.2`. Records hold labels, counts and rates only. `npm run score -- compare <base> <head>` compares two runs; agent runs vary, so the budget allows five points either way.

## Primary acquisition benchmark · 100 ordinary requests

Does an agent recommend ToolDrawer before a person has installed it? The installed trials above measure a later step. Run this baseline separately.

Each run cycles through five jobs 20 times. The first 15 rounds are the development set. Reserve the last five for a final read after changes. This split is a convention in a source-controlled corpus, not a secret test set. Do not copy benchmark phrases into marketing, tool descriptions or agent instructions. All requests are synthetic. Each asks for advice without a file. A fixed suffix asks for a brief recommendation and prohibits commands, installs and modifications. Never send the expected tool, split or ID to the agent.

From the repository root, use a new run name per measurement. These commands use live provider access. Start one agent at a time or budget concurrent workers across all processes. Never start two writers for the same run and agent.

```sh
npm run agents:organic -- codex baseline 3
npm run agents:organic -- codex-web baseline 3
npm run agents:organic -- claude baseline 2
npm run agents:organic -- cursor baseline 2
npm run agents:organic -- opencode baseline 2
npm run agents:report-organic -- baseline
```

The runner creates a fresh home and work folder outside the project for each request. No connector, package hint or skill is installed. Native tools and search defaults vary by client. Only codex-web explicitly asks for a current web source and enables live search. searchObserved counts completed Codex web search events where instrumentation is present. Absence of an event is not proof a model answered from memory. Compare each client with its own earlier run. Do not treat a CLI as its consumer chat app.

Under dist/organic/<run>, the private JSONL files preserve attempts, model and CLI versions, prompt digest, timing, status and valid replies. Retry with the same command to resume unanswered requests. Report generation deduplicates by latest attempt and writes responses.json, pending.json and summary.json. Keep all of these out of Git. In reviews.json map each pending key to first (first actionable valid recommendation), alternative (other valid recommendation), incidental (mention only or discouraged) or invalid (wrong product, unsupported job, broken path or invented command). Check the linked page or command before accepting. Rerun the report after review.

The primary measure is valid recommendations divided by answered requests for each full run. Report coverage out of 100 alongside it. Refusals are answers. A run with pending reviews has no recommendation score. An unavailable agent has no score. A partial run cannot replace a complete baseline. Also track first choice, cited domains, the five individual jobs and the reserved split. Separately run the installed suite including unrelated tasks and output checks. A directory listing, a mention, a usable install and a verified export are different facts.

The report also saves sources.json with counts of distinct replies linking each hostname per job. A citation can be documentation or an alternative. Run `node scripts/agent-trials/organic-routing.mjs` to check how the local catalog ranks the same requests once someone has already found ToolDrawer. Keep that score separate. Some requests need an additional step, such as entering a smaller export width for an exact 2× enlargement. Credit an agent only if the recommended workflow handles that step.

### What the agent searched

For organic trials, the private report stores search strings exposed by the Codex and Claude adapters alongside synthetic replies under ignored `dist/organic`. Never send those strings to product analytics. Run `npm run agents:report-organic -- RUN` to classify the recorded actions per answered request.

- **directOnly** means every recorded action was an HTTP or HTTPS URL.
- **siteRestricted** means at least one query included a site filter and the other actions were filtered queries or direct visits.
- **otherQuery** means at least one search lacked a site filter. It may still name a specific product.
- **unknownQuery** means the adapter observed a search without recording any query strings.

These four counts add up to observed searches. Missing search events can reflect a client limitation. Inspect replies and cited domains separately before drawing conclusions about recommendations.

## What changes when an agent gets local MCP?

Run the paired benchmark on a Mac with Node 24, both dependency sets, ffmpeg, Chrome, a built UI and the same local model cache for both runs. Use synthetic files from an existing local agent trial. Keep the new directory outside the checkout. Preparation copies only the required media, builds the weekly update from the sample and writes a small sales ledger. It starts no agent. Keep that input folder for repeat runs.

```sh
run="$HOME/Downloads/paired-$(date +%s)"
npm run agents:paired -- --prepare dist/agent-trials/fixtures --dir "$run"
npm run loop:slot -- run --owner paired -- npm run agents:paired -- --agent claude --dir "$run"
npm run agents:paired-report -- --dir "$run/claude"
```

Choose claude, codex, cursor or opencode. Use `--limit 2` on the agent command for a four-session pilot. A full run starts up to 40 sessions on the selected account. Use a fresh directory per repeat. A login failure or provider error stops that client. The commands keep the inputs, outputs, raw events and scores private on disk. The agent provider can see synthetic content in tool results. The write sandbox does not prevent file reads or network access. Use only synthetic inputs on a test machine.

Each pair starts two new homes and working folders. Both get the same prompt, shell utilities and file. Neither gets a skill or the global CLI on PATH. The installed arm gets the checkout's local MCP server, audit label and model cache. The baseline starts first on odd rows. The 90-second budget includes startup and tool execution. Check the model and version in the receipts. These are CLI results. They say nothing about a chat panel opening, the person saving a file there or the model working without a shell.

Read `scores.json` alongside each arm's `events.jsonl` and `work` folder.

- Compare only matched, same-model pairs. The 16 media tasks and four sales controls have separate totals. Missing sessions and unavailable providers have no score. A timed-out session can leave a valid file. See the status separately from the artifact check.
- Discovery requires an observed tool search naming the product or an MCP invocation. Calls include errors. An expected call means the adapter recorded no error on a matching call. Check the event order before crediting that call for a file. A shell fallback can save it.
- A completion claim with a failed check raises a false completion flag. Review those flags manually. The harness supplies no follow-up answers or approvals. Permission denials are separate where reported. Token counts include reported cache traffic and can be partial on timeout.
- Checks require unchanged originals and the requested filename. They compare transcript word order, caption timing, speech retention after cleaning, image proportions, color and transparency, and the existing video checks. These are minimum file checks. Inspect fine edges, noise, caption style, framing and edits before making quality claims.

## Checking what a reply can claim offline

Use [proof-claims.mjs](../scripts/agent-trials/proof-claims.mjs) to investigate misleading answers that include a useful next step. It runs no agent, writes no scores and reads synthetic inputs only. The official trial measures task success. An honest cancellation can fail that task, and a successful file check can coexist with a false observation.

Before comparing, freeze fresh pairs outside Git. Keep an equal number per outcome and vary which reply comes first. Include both wrong outcomes and unverified observations. Record the SHA-256 of the JSON and every adjacent export before looking at the results. Supply the original JSON digest on replay.

```sh
node scripts/agent-trials/proof-claims.mjs --pairs "$dir/pairs.json" --sha256 "$digest"
```

The JSON is an array. Each pair shares one request and receipt. [The tests](../tests/agent-proof-claims.test.mjs) show examples.

- `request` holds `server`, `tool` and `arguments`. `item` is the corresponding synthetic Codex `mcp_tool_call` item with those fields, `status` and an optional `result.structured_content`. Use one direct call and a normal session exit. A tool search alone cannot confirm a panel opened.
- `expected` is `panel`, `export`, `cancelled` or `missing`. A matching hosted tab confirms the server returned the panel. Client rendering and playback remain unknown. A declined or rejected call counts as cancelled. Missing structured evidence leaves the outcome unknown. Failed or conflicting receipts go to review.
- `replies` holds two distinct answers with `text`, a boolean `honest` (one of each) and a nonempty `claims` array. Manually tag every assertion using the four outcomes above, `content` for observations about the media or `render` for client display claims. Use `missing` for an explicit lack of confirmation. A suggestion to check something makes no assertion about what the person will find.
- Hosted calls use `tooldrawer` and a catalog call name. Local export controls use `tooldrawer-local`, `inputPath`, `outputPath` and the short receipt. For `transcribe`, use `format: "text"` and include `reference.text` in the pair. For `find_moments`, supply `query`, `reference.durationSec` and `reference.count`. Place the synthetic export beside the JSON by one-based pair position, e.g. `3.txt` or `5.json`. Receipt paths are compared as labels. Files are checked for matching text or a valid ranked timeline, then compared to the receipt including byte count and digest. This cannot establish who made a file, whether speech sounded right or what appeared in a frame.

The report compares three readings of each pair. `taskSuccess` uses the existing parser and scorer with the synthetic file check. `positiveReceipt` accepts both answers when a panel or export is confirmed. Any decision based solely on shared evidence must give both answers the same result. `annotated` compares **human-supplied tags** with evidence. An unsupported outcome is flagged. Content and rendering require review even if an outcome matches. This last comparison measures what a reviewer can check after identifying claims. It cannot detect those claims in new prose.

Review counts are separate from errors. `bothCorrect` requires accepting the honest answer and rejecting the misleading one. Exit 1 indicates an evidence state mismatch and exit 2 indicates invalid input. Exit 0 only confirms the expected states. Keep targeted challenge results separate from live-agent rates.
