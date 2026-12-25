# Hosted checks on this Mac

`npm run ci:local` runs the parts of [Check](../.github/workflows/check.yml) and [Local package](../.github/workflows/local-package.yml) that a Mac can run, on a clean commit, before you push. It is optional. GitHub still runs every job, and nothing here counts as a required check, reports a status or registers a runner.

```sh
npm run ci:local                                 # which hosted jobs a push would start and what this Mac can show
npm run loop:slot -- run --owner "ci local" -- npm run ci:local -- --run all
npm run ci:local -- --run local-package:22 --node ~/node22/bin/node
```

The list comes from the workflow files. If one gets a job, flag or matrix this command does not know, it stops until `scripts/ci-local.mjs` is updated.

## What a local pass shows

| Hosted job | On an Apple silicon Mac | What only GitHub shows |
| --- | --- | --- |
| `macos-latest`, Node 22 and 24 | The same verifier with an empty npm cache, on the same system and Node major. Pass a Node for each with `--node` | A freshly made machine |
| Check on Ubuntu, Node 26 | The same steps and shards. The list says so when the Node differs | Linux, and models downloaded without a saved copy |
| Ubuntu and Arm Ubuntu | Only what depends on the Node version, including the oldest one the package supports | Linux builds of the native packages and Linux paths |
| `windows-latest` | Only what depends on the Node version | Windows paths, processes and timings |
| Clean container | Nothing | `npx -y` as another user in Debian with an empty home folder |

The command never installs Node or project packages. It uses files already on this computer and refuses when `node_modules` does not match the lockfile. A package job does install the packed tarball and its dependencies into a temporary folder and downloads the models, as `verify:local-package` always does.

## What it refuses

- A checkout with uncommitted or untracked files. If the commit or files change during a job, the job fails.
- Commits by another author, until you have read them and pass `--reviewed <full commit>`. An author name can be forged, so this is a reminder. The jobs run with your user's rights and can read your files. **Never use this for a pull request from someone you do not trust.**
- Running inside GitHub Actions, so a workflow cannot turn a personal Mac into a runner.

Shell variables such as tokens and your npm settings are not passed to the jobs. Reports from ToolDrawer itself are marked as audit traffic.

## The receipt

Each run writes `dist/ci-local/<commit>/<time>/receipt.json` beside its logs. It holds the commit, workflow hashes, Node versions, times, skips and one line for each hosted job. `evidence` is `same system`, `partial` or `none`. A job that did not run here says `not run`. A partial pass never stands in for the hosted job.

## What it saves

A local pass by itself saves no hosted minutes, because GitHub runs the same jobs after the push. The saving is a push you did not make because a check failed here first. The dollar figure in the list is an estimate from six public runs on December 23 and 24, 2026, and GitHub's [list prices](https://docs.github.com/en/billing/reference/actions-runner-pricing). The public repository's standard runners are free.
