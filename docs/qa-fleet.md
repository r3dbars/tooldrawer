# Running ToolDrawer QA on several computers

One command sends the same set of application files, synthetic tests and starting seed to each selected computer. Each runs its own loopback-only Worker and isolated browser. The command exits unsuccessfully if any computer is blocked or any run fails. A passing local run cannot stand in for a remote one.

## Preview a run

Run `npm run qa:fleet -- audio local lab-mac --repeat 2 --dry-run` to print the targets, seeds and Playwright arguments without packaging files, opening a network connection or starting a test. The preview validates the plan only. Replace the example host with an approved alias before running a real job.

## Start with one computer

Use Node 24, npm, Bun, Wrangler and Google Chrome. Run `npm ci` in the controller checkout once. Run these from the project root.

```sh
npm run qa:fleet
npm run qa:fleet -- quick local --fresh
npm run qa:fleet -- audio local
npm run qa:fleet -- gpu local
```

The first command uses the checkout's installed packages and local QA weights if present. The second runs the same archive verification and installation steps as a new remote worker. It needs package registry access. Model tests may download large public weights, including about 326 MB for accelerated speech. Models run on the machine being tested.

## Connect a worker

Use a trusted macOS or Linux host with the same tools, a POSIX shell and tar. The controller uses existing SSH aliases with batch authentication and strict host verification. Check each connection through its approved channel first. A T3 link can help with setup and inspection. It does not grant SSH access. Network visibility alone does not grant command execution.

1. On the worker, make Node 24, npm, Bun and Wrangler available to a noninteractive shell. The runner also looks in the user's local Node and Bun bins, ~/.local/bin, /opt/homebrew/bin and /usr/local/bin. Install Chrome or a compatible Chromium build. Linux checks common paths under /usr/bin. Use `QA_CHROME_PATH` in the worker's own environment for a custom browser path.
2. Check the trusted host alias with a read-only command such as `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes qa-linux 'uname -sm'`. A refused connection, policy refusal or unknown key requires authorized setup on that machine. The runner changes no SSH settings and starts no persistent service.
3. Use the aliases for the machines you want to run. For example, the following command includes the controller and two workers.

```sh
npm run qa:fleet -- quick local qa-linux qa-mac
npm run qa:fleet -- sweep local qa-linux qa-mac --workers 3
npm run qa:fleet -- quick qa-linux --seed 825 --repeat 3
```

The final command runs seeds 825, 826 and 827 until a failure. Replay a failure using its recorded seed, the same inputs and the same suite. Seeds affect generated searches, tool order and history navigation. Use 1–8 workers per machine (default 2) and 1–50 rounds (default 1). Pass `--workers 1` on memory-constrained devices. Each round picks a free loopback port, so fleet runs do not clash with a local `npm run qa` on 8937 ([worker.mjs](../scripts/fleet/worker.mjs)). Use `--headed` only in an available graphical session. The SSH transport disables display forwarding.

## What is covered

| Suite | Evidence |
| --- | --- |
| quick | Search parity, typing mistakes, tool switching at four widths, history, preserved drafts and recovery after failed loads |
| audio | CPU speech to WAV to transcription, interruptions, blocked caches and failed workers |
| gpu | Hardware adapter required, WebGPU generation confirmed by the app, validated WAV and transcript keywords |
| hosts | Simulated Claude and ChatGPT panels, sample transcription, playback and recovery |
| stress | Quick cases and the full stress directory, including CPU inference |
| sweep | Stress, all standalone tool pages and the simulated host cases |

The GPU check reports what this browser can use. A headless Linux session can lack acceleration even if the computer has a GPU. Screens at phone widths are emulated. For signed-in client evidence use [host acceptance](host-acceptance.md). For real phones use [device QA](device-qa.md).

## Read a run

The command prints its unique folder under `dist/fleet`. Open `summary.json` for the Git commit, dirty flag, source hash, test selection, seed, hardware, browser, test counts and failures. Check `hosts/<alias>/runner.log` for connection problems. Each remote machine keeps its own files in `~/.cache/tooldrawer-qa/<run-id>`. Local runs live in `hosts/local` under the run folder. Each worker keeps `dist/worker.log`, `dist/receipt.json` and the Playwright report in the round's `out` directory. Receipts summarize audio checks without forwarding samples.

The test package uses Git-listed files from src, public, the QA tests and fixtures, plus selected build scripts, runner files, configuration and package manifests. This includes edits to tracked files. Add new app or test files to Git before relying on them in distributed checks. The archive excludes Git history, local environment files, browser profiles, QA weights and prior results. Keep private data out of source and fixtures. Use trusted machines only. Run folders stay on disk for diagnosis and can be removed when no longer needed.
