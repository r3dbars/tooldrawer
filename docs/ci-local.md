# Automatic checks on this Mac

GitHub bills Actions minutes in the private `r3dbars/tooldrawer-dev`. Runs on our own machine are free, and so are GitHub's standard machines in the public `r3dbars/tooldrawer`. So the private repository runs its everyday checks on Justin's Mac.

| When | Private repository | Public repository |
| --- | --- | --- |
| Pull request | `npm run check:fast` on the Mac. If package files changed, also the package check on the Mac | Sharded full check and every system, on GitHub |
| Push to `dev` | `npm run check` on the Mac. If package files changed, also the package check on the Mac | — |
| Push to `main` | Nothing. `npm run release` already checked the commit | Full check. If package files changed, every system |
| Dependabot pull request | On GitHub, because it installs packages nobody has reviewed | — |
| Publishing | On GitHub, started by hand | On GitHub, started by hand |

A newer push cancels the older run of the same branch. The Mac takes one Check job at a time and shares the machine's [heavy-job slots](agent-loop.md) for it.

If the Mac is off or asleep, jobs wait. GitHub fails a job that has waited 24 hours; rerun it once the Mac is back.

## While GitHub Actions cannot start

When billed GitHub jobs are paused, `npm run ci:local` is the verification record. Each run writes a receipt under `dist/ci-local/`. That receipt is local evidence only: it is not a required check, reports no GitHub status and does not register a runner.

```sh
npm run ci:local                                 # which hosted jobs a push would start and what this Mac can show
npm run loop:slot -- run --owner "ci local" -- npm run ci:local -- --run all
npm run ci:local -- --run local-package:22 --node ~/node22/bin/node
```

The list comes from the workflow files. After any change to what one of them does, this command and its test stop until someone compares it with `scripts/ci-local.mjs` and updates the value it prints. Comments and action versions may change freely.

## What a local pass shows

| Hosted job | On an Apple silicon Mac | What only GitHub shows |
| --- | --- | --- |
| `macos-latest`, Node 22 and 24 | The same verifier with an empty npm cache, on the same system and Node major. Pass a Node for each with `--node` | A freshly made machine |
| Check on Ubuntu, Node 26 | The same steps and shards, with the pinned Bun. The list says so when the Node differs | Linux, a fresh `npm ci`, and models downloaded without a saved copy |
| Ubuntu and Arm Ubuntu | Only what depends on the Node version, including the oldest one the package supports | Linux builds of the native packages and Linux paths |
| `windows-latest` | Only what depends on the Node version | Windows paths, processes and timings |
| Clean container | Nothing | `npx -y` as another user in Debian with an empty home folder |

The command never installs Node or project packages. It uses files already on this computer and refuses when `node_modules` does not match the lockfile. A package job does install the packed tarball and its dependencies into a temporary folder and downloads the models, as `verify:local-package` always does.

## What it refuses

- A checkout with uncommitted or untracked files. If the commit or files differ when a job ends, the job fails.
- Commits by another author, until you have read them and pass `--reviewed <full commit>`. An author name can be forged, so this is a reminder. The jobs run with your user's rights and can read your files. **Never use this for a pull request from someone you do not trust.**
- A Bun other than the one in `.bun-version`, for the two unit jobs. Put the pinned one first on `PATH`.
- Running inside GitHub Actions. `npm run ci:local` is a command on this computer, not a workflow step. The registered `tooldrawer-mac` runner is separate: it runs the workflow files, never this command.

Tokens and npm settings in shell variables are not passed to the jobs. Files in your home folder stay readable, and the verifier's `npx` checks use your `~/.npmrc`, so a private registry there can change the result. Reports from ToolDrawer itself are marked as audit traffic.

## The receipt

Each run writes `dist/ci-local/<commit>/<time>/receipt.json` beside its logs. It holds the commit, workflow hashes, Node versions, times, skips and one line for each hosted job. `evidence` is `same system`, `partial` or `none`. A job that did not run here says `not run`. A partial pass never stands in for the hosted job.

## Before a package release

The Mac cannot check Windows, Linux or the clean container. Before publishing the `tooldrawer` package, start [Local package](https://github.com/r3dbars/tooldrawer-dev/actions/workflows/local-package.yml) by hand on `dev` and wait for every system to pass. One run uses about $0.25 of the account's monthly Actions credit.

## The Mac runner

The runner carries the label `tooldrawer-mac`. Register it on the private repository only. On a public repository, a stranger's pull request could run code on the Mac.

Set it up from Terminal, signed in to `gh` as an admin of the repository. Take the download for the Mac's chip, and the checksum to verify, from [New self-hosted runner](https://github.com/r3dbars/tooldrawer-dev/settings/actions/runners/new). Then, in the extracted folder:

```sh
./config.sh --unattended --url https://github.com/r3dbars/tooldrawer-dev --labels tooldrawer-mac \
  --token "$(gh api -X POST repos/r3dbars/tooldrawer-dev/actions/runners/registration-token --jq .token)"
./svc.sh install && ./svc.sh start
```

It starts whenever that user signs in. `./svc.sh status`, `stop` and `start` control it. To remove it, run `./svc.sh uninstall` and delete the runner under the repository's Settings → Actions → Runners.

## What it saves

Everyday private-repo checks do not use billed GitHub minutes when they run on the Mac. A `ci:local` pass still helps when it stops a push that would have failed, and while Actions cannot start it is the record that the Mac could run the hosted parts. The dollar figure in the list is an estimate from six public runs on December 23 and 24, 2026, and GitHub's [list prices](https://docs.github.com/en/billing/reference/actions-runner-pricing). The public repository's standard runners are free.
