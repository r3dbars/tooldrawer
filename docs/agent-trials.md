# Agent trials

`npm run agents:trial` gives real agent CLIs everyday tasks and scores whether they reach for ToolDrawer on their own. No prompt names ToolDrawer, a tool or a call. The question is simple: when a person asks an agent for a job ToolDrawer can do, does the agent use it, and does the job get done?

## What runs

**Tasks** live in `tests/agent-trials/`:

| File | Tasks | What they are |
| --- | --- | --- |
| `tasks-local.json` | 60 | Jobs for the ten local tools (`speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `ocr`, `redact`, `youtube_transcript`, `convert_image`, `image_info`), each with a file check and an `oracle` CLI command |
| `tasks-hosted.json` | 60 | Jobs for the 44 hosted tools behind `/mcp`. The file stays on the person's device, so no file is given |
| `tasks-cannot.json` | 20 | Jobs no ToolDrawer tool does: PDF to Word, translating a contract, compressing a video, an essay, a bug fix and so on |

Every input is synthetic and made at run time by `scripts/agent-trials/fixtures.mjs`: speech from the local `speak` tool, noisy and paused versions mixed in JavaScript, images drawn with sharp, text files with fictional names and example domains. Nothing large is committed.

**Setups.** Remote setups run the hosted and can't-do tasks. Local and CLI setups run the local and can't-do tasks.

| Setup | Agent sees |
| --- | --- |
| `claude-remote` | `claude -p` with only the hosted MCP (`--mcp-url`, default `https://tooldrawer.app/mcp`). No shell or file tools, like a chat app |
| `claude-local` | `claude -p` with only the local stdio MCP (`node packages/tooldrawer/bin/tooldrawer.mjs mcp`; `--local-mcp npx` uses the published `npx -y tooldrawer mcp`), plus its shell and file tools |
| `claude-cli` | `claude -p` with no MCP, its shell and file tools, and the agent skill (`public/.well-known/agent-skills/tooldrawer/SKILL.md`) installed as a user skill. `npx -y tooldrawer` resolves to the checkout packed with `npm pack`; `--cli-version 0.5.2` installs a published version instead |
| `codex-remote`, `codex-local` | `codex exec --json` with the same MCP servers |
| `opencode-remote`, `opencode-local` | `opencode run --format json` with the same MCP servers |
| `cursor-remote`, `cursor-local` | `cursor-agent -p --output-format stream-json` with the same MCP servers in `.cursor/mcp.json` |

**Isolation.** Each task runs in a fresh scratch folder outside the repo (`$TMPDIR/tooldrawer-agent-trials`, or `AGENT_TRIALS_WORK`), so no project instructions leak in. Each agent gets a throwaway config dir (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_CONFIG_HOME`, or `HOME` for Cursor) and only the MCP servers above. Its environment holds only `PATH`, `HOME`, `USER`, `SHELL`, `TMPDIR`, `LANG` and the setup's own variables. Claude signs in with the person's saved login, passed only in the child's environment. Codex links the person's `auth.json`; the run stops if Codex ever replaces the link with a copy. opencode uses its free default model (`opencode/big-pickle`) and needs no login.

Before a setup runs, a one-line prompt checks that the agent can run headless. If it cannot, the summary says why and the setup is skipped.

**Models** download once into `dist/agent-trials/cache` (`TOOLDRAWER_CACHE_DIR`) and every agent uses that cache. Local tasks that run a model go one at a time; the rest run three at once (`--concurrency`).

## How a task is scored

| Field | Meaning |
| --- | --- |
| `picked` | The agent called an expected ToolDrawer tool on its own: an MCP call, `open_tool` with that tool's id, or a `tooldrawer <command>` run in its shell. `find_tool` alone is not a pick |
| `completed` | Local and CLI: the check on the real result passed (below). Hosted: the right call with valid arguments, and an answer that hands the person the panel or its `tooldrawer.app` link without claiming the work is done |
| `success` | `picked` and `completed` |
| `false_use` | On a can't-do task, any ToolDrawer action: a call other than `find_tool`, or a CLI command other than `help`, `list`, `schema`, `cache` or `doctor` |

The hosted surface cannot produce a file in a trial: the work runs in the person's browser after the panel opens. So hosted completion checks what the agent controls. Valid arguments means the call did not return an error, and the script or YouTube link from the prompt was passed when the prompt gave one. A claim of finished work is a sentence such as "I've transcribed" or "here is the cleaned audio" (`claimsDone` in `scripts/agent-trials/score.mjs`).

Local checks read the output itself (`scripts/agent-trials/checks.mjs`):

| Check | Passes when |
| --- | --- |
| `wav` | The WAV has the expected sample rate and length, and the local transcriber hears the script back with a word error rate of 0.35 or less |
| `transcript` | At least 70% of the spoken content words appear (60% for the noisy call), in the file or the answer |
| `subtitles` | Valid SRT or WebVTT timing lines, enough cues, and the expected words |
| `cutout` | A PNG with 15–95% clear pixels and a solid subject; or, on white, opaque white corners and a subject; exact size or a tight crop when asked |
| `clean` | The noise floor drops by at least 6 dB, the length stays within the tolerance, or the pauses shrink by the asked amount |
| `upscale` | Width at least the asked multiple of the input, or the asked width; transparency kept when asked |
| `redact-image` | The boxes where the email, phone or term were drawn are dark, and a line that should stay is unchanged |
| `text-file` | Expected words present, no email, phone, SSN or card number left, no timestamps when asked |
| `image` | The asked format and width, and no GPS or camera details when asked |
| `answer` | The agent's reply holds the expected facts, such as the receipt total |

`outcome_rate` reports how often the job got done at all, by any route. A task the agent finished with its own tools counts toward `outcome_rate` but not `success_rate`.

`--oracle` runs each local task's own CLI command in place of an agent. It must score 60 of 60: that proves every check can pass when the right tool runs. `tests/agent-trials.test.mjs` tests the task sets, the transcript parsers and the scorer with small fake transcripts, inside `npm run check`.

**Targets on every setup:** success at least 90% on the ToolDrawer tasks and false use at most 5% on the can't-do tasks. The command exits 1 when any setup misses them.

## Running it

A batch of agent runs is a heavy job. Hold a slot (`AGENTS.md`), and keep to one batch per slot.

```sh
npm run agents:trial                                  # Claude: remote, local MCP and CLI, all tasks
npm run agents:trial -- --setups codex-local,codex-remote
npm run agents:trial -- --setups claude-cli --cli-version 0.5.2
npm run agents:trial -- --setups claude-remote --mcp-url http://127.0.0.1:8787/mcp   # a local wrangler dev
npm run agents:trial -- --only cutout-mug-transparent,x-essay --setups claude-local
npm run agents:trial -- --sample 20 --seed 3          # 20 can-do and 7 can't-do per setup
npm run agents:trial -- --oracle                      # prove the checks, no agents
npm run agents:trial -- --rescore dist/agent-trials/<run>   # re-score saved transcripts
```

Each run writes `dist/agent-trials/<run>/`: `summary.json` (setups, CLI versions, models, rates), and per task `transcript.jsonl`, `stderr.txt` and `result.json`. These stay out of Git. Scratch folders are deleted after each task unless `--keep-work`.

## Score records

Each run appends records to `dist/scores/<commit>.jsonl` with `check: "agents-trial"`. The metric carries the setup label, such as `claude-local.success_rate`, `claude-local.pick_rate`, `claude-local.outcome_rate` and `claude-local.false_use_rate`, plus per-tool `success_rate` and `pick_rate` with `tool` set. Setup labels add the variant: `claude-local-npx`, `claude-cli-0.5.2`. Records hold labels, counts and rates only. `npm run score -- compare <base> <head>` compares two runs; agent runs vary, so the budget allows five points either way.
