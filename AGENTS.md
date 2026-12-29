# ToolDrawer

ToolDrawer gives people and their agents a library of small AI tools that run on their own devices. Each tool does one job. The agent chooses how to combine tools for the outcome the person wants. Skills capture combinations worth repeating. Start any new tool with the [new tool playbook](docs/new-tool-playbook.md).

## One public repository

Development happens in the open at [r3dbars/tooldrawer](https://github.com/r3dbars/tooldrawer). `dev` holds work in progress. `main` holds released work. Everything pushed here is public at once, including branches, commit messages and pull requests.

If you are not a maintainer, start with [Contributing](CONTRIBUTING.md). Work on a branch in your fork and open a pull request into `dev`. The release steps below are for the owner. Cloning the repository, opening a pull request or having one merged gives nobody access to production.

## How we build

**Design for agents from the start.** Read the [seven product rules](docs/app-design.md#agent-first-product-rules) before proposing or changing a tool, command or skill. An agent must be able to finish the job without operating a graphical interface. Keep local inference free, pass usable files between tools and let the agent choose what to read. One plan should handle hundreds of files. Name a useful combination and [prove it](docs/tool-quality.md#agent-execution-and-handoff).

**One clear job per tool. Every control should help someone produce, check or keep the result.** Keep the first action obvious, the controls steady under a thumb and the technical choices out of the way.

1. **Before planning or changing anything people see, hear or interact with**, read the [ToolDrawer design philosophy](docs/app-design.md). This includes web and chat, new tools, copy, interaction fixes and changes to loading or output. Identify the person's input, desired result, how they can check it and what they take away.
2. **Before adding a control**, read the [component guide](docs/component-guide.md) and start from its Kit index. Look for the same interaction in Text to Speech or Speech to Text. Reuse shared behavior where it fits, and add missing pieces to the kit, not the tool. Explain what would become harder for the person if the new control were missing.
3. **Before handoff**, use the relevant [quality checks](docs/tool-quality.md). A new tool must pass the checklist at the top. Try the changed flow with realistic synthetic input. Check the result itself, including the exported file when applicable. Report what you verified, where you tested and any gaps. A skipped test is not a pass.

When delegating product work, include the user outcome and these guide paths in the brief. Keep durable design decisions in the philosophy and reusable interaction details in the component guide.

## Where things are

| On screen | Id and page | Hosted call | CLI command | Panel code |
| --- | --- | --- | --- | --- |
| Text to Speech | `voice` | `read_aloud` | `speak` | `src/tools/voice.js` |
| Speech to Text | `transcribe` | `transcribe_audio` | `transcribe` | `src/tools/transcribe.js` |
| Background Remover | `cutout` | `cutout` | `cutout` | `src/tools/local-vision.js` |
| Clean Up Audio | `clean-audio` | `clean_audio` | `clean-audio` | `src/tools/sound.js` |
| Image Upscaler | `upscale` | `upscale` | `upscale` | `src/tools/photos.js` |
| Remove Fillers & Pauses | `edit-video` | `edit_video` | `edit-video` | `src/tools/edit-video.js` |
| Add Captions | `add-captions` | `add_captions` | `add-captions` | `src/tools/edit-video/captions.js` |
| Reframe Video | `reframe-video` | `reframe_video` | `reframe-video` | `src/tools/reframe-video.js` |
| Find Video Moments | `find-moments` | `find_moments` | `find-moments` | `src/tools/find-moments.js` |
| Identify Speakers | `identify-speakers` | `identify_speakers` | `identify-speakers` | `src/tools/identify-speakers.js` |
| Remove Background Music | `remove-music` | `remove_music` | `remove-music` | `src/tools/remove-music.js` |

A command's code is `packages/tooldrawer/src/tools/<command>.mjs` (except `add-captions`, which lives in `edit-video.mjs`). Its local MCP call has the same name with underscores.

These folders have their own short guide: what each file is for, what is generated and which test to run. Read it before you edit there: [src/tools](src/tools/AGENTS.md), [src/ui](src/ui/AGENTS.md), [src/worker](src/worker/AGENTS.md), [packages/tooldrawer](packages/tooldrawer/AGENTS.md), [scripts](scripts/AGENTS.md), [tests](tests/AGENTS.md).

| Task | Read first |
| --- | --- |
| New tool, from model to release | [new tool playbook](docs/new-tool-playbook.md); start with `npm run new-tool` |
| Convert a model, or compare one with its original | [convert-model](.agents/skills/convert-model/SKILL.md), [match-model](.agents/skills/match-model/SKILL.md) |
| Shrink a model's download | [model compression](docs/model-compression.md) |
| Pin, host, cache and fall back model files | [adding a model](docs/model-delivery.md#adding-a-model) and [the rules](docs/model-delivery.md#rules) |
| Run a model on GPU or CPU, desktop or phone | [what runs where](docs/local-runtime-plan.md#what-runs-where-exists), [device QA](docs/device-qa.md) |
| Add or change an MCP tool or chat panel | [steps](docs/mcp-tools.md#steps) and [rules](docs/mcp-tools.md#rules-and-what-enforces-them), [host acceptance](docs/host-acceptance.md) |
| Grade MCP tool descriptions and sibling overlap | [tool grading](docs/tool-grading.md); `npm run tools:grade` |
| CLI and local stdio MCP | [maintaining the package](docs/agent-cli.md#maintaining-the-package) |
| Reporting, privacy of events | [telemetry rules](docs/telemetry.md#rules); event fields in the [reference](docs/telemetry-reference.md) |
| Tests and browser QA | [fast check](docs/agent-loop.md#fast-check), [pick a browser test](docs/browser-qa.md#pick-the-smallest-matching-test) |
| Prove a whole flow end to end | [proofs](docs/proofs.md): `npm run proof -- --list`, then `npm run proof -- --only <id>`. A run of all of them needs a paired iPhone and Keychain secrets |
| Do agents reach for ToolDrawer on their own? | [agent trials](docs/agent-trials.md): `npm run agents:trial` |
| Any other guide | [docs index](docs/README.md) |

## Models

- Pin model files with `npm run add-model` (revision, SHA-256 and part hashes in `src/tools/model-files.json`), then `npm run models -- --verify`. Never hand-edit hashes.
- A function whose text is sent to a worker with `toString()` must be self-contained: no imports and no names from outside it. One that is not can pass its unit tests and still fail in the browser. `tests/source-rules.test.mjs` checks every one.
- Run new models on CPU first. Add a GPU path only with a benchmark and a CPU fallback. It may go into `dev` for computers only. Phones and tablets stay on the CPU until a test on a physical phone passes.
- Never commit model weights, compact files, captured activations or evaluation audio.
- Mirror objects at `models.tooldrawer.app` are content-addressed. Upload new ones with Justin's OK before the manifest points at them. Never overwrite or delete one.

## Development and releases

- New checkout: install Node.js 24 or 26 and Bun at the version in `.bun-version`, then run `npm ci` and `npm ci --prefix packages/tooldrawer`. `npm run check` and `npm run check:fast` build the UI for you. Before you run one test file yourself, run `npm run build:ui`, or it cannot find `html.generated.js`.
- Start a short-lived branch from the latest `dev` and bring it back through a pull request into `dev`. Check the branch and working tree before edits. Keep other people's changes intact.
- Run `npm run dev` for a local preview and close it when you finish. While editing, `npm run check:fast -- --direct` runs the tests that load your changed files, in seconds. `npm run check:fast` runs the tests and checks that cover your change. Run `npm run check` before handing off. For inference changes also run the browser benchmark ([model benchmarks](docs/model-benchmarks.md#reproduce)) and verify real output by ear, eye or reading.
- `npm run check` runs the unit, package and discovery tests and checks a local Worker. It opens no page or chat panel, so also run the [matching browser test](docs/browser-qa.md#pick-the-smallest-matching-test) for anything people see. The first run needs the network: the package tests download the speech and photo models, under 100 MB. On a computer with ffmpeg and a Chrome that can save MP4, they also run the real video tools and download those models, over half a gigabyte.
- At most three heavy jobs run at once on a shared machine: `npm run check`, `npm run qa`, `npm run bench:models`, other headless Chrome and `claude -p`. Run each one in a slot, such as `npm run loop:slot -- run --owner "<task>" -- npm run check`, which waits its turn. `loop:fix`, `loop:auto`, `loop:targets`, `loop:audit-traffic`, `proof` and `score:candidate` take [their own](docs/agent-loop.md#heavy-job-slots).
- Give each concurrent browser QA run its own `QA_PORT`. Never stop another run that holds the default port.
- "Commit", "push", "save" and "show me" refer to development only. A push is public, so read the full diff and the commit messages first. Push a development branch, never `main`, and never force push `dev` or `main`. Keep private experiments and previews local unless Justin requests a shared preview.
- Production requires Justin's explicit request to release or go live. A merged pull request, a passing check or write access is not that request. Never push directly to main. Never deploy with Wrangler yourself: [a guard](scripts/guard-deploy.mjs) refuses it. Publishing `tooldrawer` to npm or an MCP registry is also a production release.
- **Publishing from this repository is on hold.** The npm workflow accepts one version, 0.12.0. Do not dispatch it, even as a rehearsal, until Justin explicitly asks for that version. Use `publish-npm.yml` from one exact `main` commit whose Check passed. The website, the MCP Registry and every other npm version stay on hold: do not run `npm run release -- --publish` or dispatch another publishing workflow, even as a rehearsal, until they are migrated separately and Justin lifts the rest of [the hold](docs/distribution.md#publishing-hold). After that, release only a clean, pushed `dev` that contains `origin/main`, with the exact command `npm run release` prints for the approved commit. Recheck if the candidate changed.
- After publishing, verify the public site and report the release tag and remaining test gaps, including signed-in hosts (`npm run verify:connectors -- --status`). Keep the local checkout on `dev`.
- Never add an older private checkout as a remote here, and never push its branches, tags or commits. Bring over an outstanding patch as a reviewed diff on a new branch. Commit with a GitHub no-reply address. See [the repository rules](docs/distribution.md#github).
- Keep model execution local and preserve the no-account flow. The one exception is ToolDrawer Pro, the paid tier for open-weight models that cannot run on a phone or laptop even after shrinking. Nothing is built yet. New services, hosted infrastructure, GPU spend and pricing need Justin's approval. Read [its rules](docs/new-tool-playbook.md#5b-pro-too-big-for-a-device) first.

## Privacy and repo hygiene

- Telemetry sends fixed labels, counts and timings only. Never send or log user text, audio, files, transcripts, names or web addresses.
- Use fictional names and example domains in tests, fixtures, docs and commits. No real users, customers or contacts.
- Describe outside products by their behavior. Keep research notes in local folders outside Git.
- Keep secrets, traces, reports, downloaded results and model caches out of Git.

## Keep our testing out of adoption metrics

- Before any live test, use an audit connector (`https://tooldrawer.app/mcp?td_probe=audit` or `/mcp/claude?td_probe=audit`), `?td_probe=audit` on website links, or the audit headers from [qa-run.mjs](scripts/loop/qa-run.mjs). For ongoing manual testing on each browser profile open `https://tooldrawer.app/?td_debug=1` first. Never use a personal unmarked connector for tests.
- Exercise telemetry during QA. Use `TOOLDRAWER_DIAGNOSTICS=audit` with a fresh `TOOLDRAWER_QA_RUN` on supported CLI and stdio builds. On older packages use a verified audit shim. Respect privacy switches and offline mode.
- For new tools and changed flows, prove the output and the telemetry separately. Run `npm run qa:coverage` and `npm run qa:coverage -- --card --web-only` on unique QA ports. For live checks match expected events in PostHog and confirm zero adoption matches. Never call a collector response alone proof of delivery. See [telemetry](docs/telemetry.md).
- Report unmarked traffic as unattributed. Never count it as verified external usage.

## Reproducing user reports

Use [browser QA](docs/browser-qa.md) and `npm run qa -- --list` to find the matching flow. Reproduce the reported action order with synthetic input, verify output contents, and retain regression coverage. Separate standalone browser evidence from simulated MCP host, actual client and production evidence.
