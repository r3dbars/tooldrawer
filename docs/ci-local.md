# Checking changes locally and on GitHub

GitHub runs the public repository's automated checks on GitHub-hosted machines. Keep personal machines disconnected from public workflows. Review changes from external contributors before approving their workflow runs, including changes to scripts and dependencies.

The Check workflow runs for pull requests targeting `dev` or `main` and pushes to those branches. The Local package workflow tests the package across systems when its path filters match. Neither workflow publishes a release.

## Running a trusted change locally

Use `npm run ci:local` to see which checks you can reproduce on your machine. Local results help diagnose failures. GitHub reports its own checks separately.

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
- Running inside GitHub Actions. `npm run ci:local` is a command on this computer, not a workflow step. Keep public pull requests off personal machines.

Tokens and npm settings in shell variables are not passed to the jobs. Files in your home folder stay readable, and the verifier's `npx` checks use your `~/.npmrc`, so a private registry there can change the result. Reports from ToolDrawer itself are marked as audit traffic.

## The receipt

Each run writes `dist/ci-local/<commit>/<time>/receipt.json` beside its logs. It holds the commit, workflow hashes, Node versions, times, skips and one line for each hosted job. `evidence` is `same system`, `partial` or `none`. A job that did not run here says `not run`. A partial pass never stands in for the hosted job.

## Before a package release

Run [Local package](https://github.com/r3dbars/tooldrawer/actions/workflows/local-package.yml) on the exact candidate with strict release mode enabled and model downloads included. Check the results on every system, including the clean container. A passing check does not authorize publication.
