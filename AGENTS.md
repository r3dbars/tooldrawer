# ToolDrawer

ToolDrawer gives people and their agents a library of small AI tools that run on their own devices. Each tool does one job. The agent chooses how to combine tools for the outcome the person wants. Skills capture combinations worth repeating. Start any new tool with the [new tool playbook](docs/new-tool-playbook.md).

## Public forks

If you cloned the public repository or a fork of it, start with [Contributing](CONTRIBUTING.md). Branch from public `main` in your fork. The `dev` branch, development pushes and release steps below apply only to the private maintainer checkout.

## How we build

**Design for agents from the start.** Read the [seven product rules](docs/app-design.md#agent-first-product-rules) before proposing or changing a tool, command or skill. An agent must be able to finish the job without operating a graphical interface. Keep local inference free, pass usable files between tools and let the agent choose what to read. One plan should handle hundreds of files. Name a useful combination and [prove it](docs/tool-quality.md#agent-execution-and-handoff).

**One clear job per tool. Every control should help someone produce, check or keep the result.** Keep the first action obvious, the controls steady under a thumb and the technical choices out of the way.

1. **Before planning or changing anything people see, hear or interact with**, read the [ToolDrawer design philosophy](docs/app-design.md). This includes web and chat, new tools, copy, interaction fixes and changes to loading or output. Identify the person's input, desired result, how they can check it and what they take away.
2. **Before adding a control**, read the [component guide](docs/component-guide.md) and start from its Kit index. Look for the same interaction in Text to Speech or Speech to Text. Reuse shared behavior where it fits, and add missing pieces to the kit, not the tool. Explain what would become harder for the person if the new control were missing.
3. **Before handoff**, use the relevant [quality checks](docs/tool-quality.md). A new tool must pass the checklist at the top. Try the changed flow with realistic synthetic input. Check the result itself, including the exported file when applicable. Report what you verified, where you tested and any gaps. A skipped test is not a pass.

When delegating product work, include the user outcome and these guide paths in the brief. Keep durable design decisions in the philosophy and reusable interaction details in the component guide.

## Where things are

| Task | Read first |
| --- | --- |
| New tool, from model to release | [new tool playbook](docs/new-tool-playbook.md); start with `npm run new-tool` |
| Shrink a model's download | [model compression](docs/model-compression.md) |
| Pin, host, cache and fall back model files | [model delivery](docs/model-delivery.md) |
| Run a model on GPU or CPU, desktop or phone | [local runtime](docs/local-runtime-plan.md), [device QA](docs/device-qa.md) |
| Add or change an MCP tool or chat panel | [MCP tools](docs/mcp-tools.md), [host acceptance](docs/host-acceptance.md) |
| Grade MCP tool descriptions and sibling overlap | [tool grading](docs/tool-grading.md); `npm run tools:grade` |
| CLI and local stdio MCP | [agent CLI](docs/agent-cli.md) |
| Reporting, privacy of events | [telemetry](docs/telemetry.md) (Rules section first), [telemetry reference](docs/telemetry-reference.md) |
| Tests, browser QA, benchmarks | [browser QA](docs/browser-qa.md), [model benchmarks](docs/model-benchmarks.md) |
| Any other guide | [docs index](docs/README.md) |
| Prove the whole system end to end | [proofs](docs/proofs.md): `npm run proof` |
| Do agents reach for ToolDrawer on their own? | [agent trials](docs/agent-trials.md): `npm run agents:trial` |

## Models

- Pin model files with `npm run add-model` (revision, SHA-256 and part hashes in `src/tools/model-files.json`), then `npm run models -- --verify`. Never hand-edit hashes.
- Functions serialized into workers (`installDelivery`, `decodeKokoroCompact`, `cachedKokoroQ8`, `createRuntime`) must stay self-contained: no imports or outside variables.
- A smaller model file ships only with a pinned decoded SHA-256, a tested fallback to the original, and a guard for any host not yet tried on a real device. Judge lossy files on held-out inputs, paired per clip against the shipped file.
- Measure download savings through the app, not `bench:models`; the benchmark bypasses the app's delivery layer.
- Run new models on CPU first. Add a GPU path only with a benchmark and a CPU fallback. It may go into `dev` for computers only. Phones and tablets stay on the CPU until a test on a physical phone passes.
- Never commit model weights, compact files, captured activations or evaluation audio.
- Mirror objects at `models.tooldrawer.app` are content-addressed. Upload new ones with Justin's OK before the manifest points at them. Never overwrite or delete one.

## Development and releases

- Work on `dev`. Check the branch and working tree before edits. Keep other people's changes intact. For concurrent work use a short-lived branch off `dev` and integrate it into `dev`.
- Run `npm run dev` for a local preview. While editing, `npm run check:fast -- --direct` runs the tests that load your changed files, in seconds. `npm run check:fast` runs every test your change can reach. Run `npm run check` before handing off. For inference changes also run the browser benchmark ([model benchmarks](docs/model-benchmarks.md)) and verify real output by ear, eye or reading.
- `npm run check` includes package tests in this checkout. When you touch it or a file it shares, also run `node scripts/sync-cli-shared.mjs --check` and `npm test --prefix packages/tooldrawer`.
- Give each concurrent browser QA run its own `QA_PORT`. Never stop another run that holds the default port.
- "Commit", "push", "save" and "show me" refer to development only. Push experiments to `origin/dev`. Keep previews local unless Justin requests a shared preview.
- Production requires Justin's explicit request to release or go live. Use `npm run release` on a clean, pushed `dev` that contains `origin/main`, and use its exact command for the approved commit. Recheck if the candidate changed. Do not deploy with raw Wrangler or push directly to main. Publishing `tooldrawer` to npm or an MCP registry is also a production release.
- After publishing, verify the public site and report the release tag and remaining test gaps, including signed-in hosts (`npm run verify:connectors -- --status`). Keep the local checkout on `dev`.
- The development remote is the private `r3dbars/tooldrawer-dev`. The public `r3dbars/tooldrawer` is a release mirror with its own history. Never add it as a remote here or push this history, a branch or a tag to it. Update it only when Justin asks, following [the mirror steps](docs/distribution.md#github).
- Keep model execution local, except for Pro tools (below). Preserve the no-account flow and avoid adding hosted infrastructure without discussing it with Justin.

## Pro: hosted large models

ToolDrawer Pro is the paid tier for large open-weight models that cannot run on a phone or laptop. Free tools stay on the device; Pro runs on GPUs we rent and host.

- Host a model only when it cannot run locally, even after shrinking. Record the measured reason. If a local model gives an acceptable result, ship that instead.
- A Pro tool keeps the same panel, MCP tool and CLI command. Only the runner changes. Follow [stage 5b of the playbook](docs/new-tool-playbook.md#5b-pro-too-big-for-a-device).
- Before the person sends anything, the panel says the job runs on ToolDrawer's server and what happens to the file.
- Never log or keep inputs or results after a job. Telemetry for hosted jobs follows the same rules as on-device tools.
- Accounts and billing apply to Pro only. The free path keeps working with no account.
- New services, GPU spend and pricing need Justin's approval.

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
