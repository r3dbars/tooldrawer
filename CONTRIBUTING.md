# Your first contribution

If you can tell us where a tool let you down, you can help. You don’t need to know how the model works.

Try [Background Remover](https://tooldrawer.app/cutout) on your phone. Choose [the headphones](public/examples/studio.webp). Switch the background to **White**, then **Dark**. Look at the edge of the headband. Is any of it missing? Choose **Transparent**, save the PNG and open it over another color.

If the problem only appears after saving, say so. That tells us where to start looking.

## Send a report or an idea

- [Report a bug](https://github.com/r3dbars/tooldrawer/issues/new?template=bug.yml). A sample, the exact taps and what happened are enough.
- [Suggest a tool or model](https://github.com/r3dbars/tooldrawer/issues/new?template=idea.yml). What do you have, what do you want to keep and how would you know it worked?
- For help with setup, see [Support](SUPPORT.md). For privacy or security problems, [write privately](SECURITY.md).

Issues and forks are public. Use made-up examples. Leave personal files, chat history, tokens and raw logs out of reports.

## Make a change

Development happens in the public repo. `dev` holds work in progress and `main` holds released work. To propose a patch, [fork the repo](https://github.com/r3dbars/tooldrawer/fork), work on a branch in **your fork** and open a pull request into `dev`. You don’t need write access, deployment keys or an npm account.

The owner decides when to release. Merging your change into `dev` does not put it on the website or npm.

For a typo, switch to the `dev` branch on GitHub, use the pencil icon and preview the change. For code, install Node.js 24 or 26, npm, [Bun](https://bun.sh/) at the [pinned version](.bun-version) and Chrome. The checks run on macOS and Linux. On Windows, work inside WSL. Replace YOUR-USERNAME with your GitHub name.

```sh
git clone https://github.com/YOUR-USERNAME/tooldrawer.git
cd tooldrawer
git remote add upstream https://github.com/r3dbars/tooldrawer.git
git fetch upstream dev
git switch -c fix-sample --no-track upstream/dev
npm ci
npm ci --prefix packages/tooldrawer
npm run dev -- --ip 127.0.0.1 --port 18735 --local-upstream 127.0.0.1:18735 --inspector-port 0
```

The fetch and switch commands above work even if your fork only has `main`. They start your branch from the project's `dev` and leave your fork as the push destination.

Open [your local copy](http://127.0.0.1:18735/voice). Press **Play** and watch the highlighted words move. Save the WAV, open it in another player and listen for the first and last words. If the port is busy, change both copies of 18735 and open the matching address. Stop the preview with Ctrl+C.

## Pick a small first change

| What you noticed | Where to look | How to check |
| --- | --- | --- |
| A guide uses a different word from the button | [Tool guides](src/guides.js) | Read the instructions beside the running tool. |
| A keyboard shortcut stops working | `onKeydown` in [voice.js](src/tools/voice.js) and [its tests](tests/qa/voice.spec.mjs) | Repeat the same keys without touching the mouse. |
| A CLI example is wrong | [Command catalog](packages/tooldrawer/src/catalog.mjs) | Run the [checkout version](docs/agent-cli.md#running-from-a-local-checkout) and open the file. |

Before a bigger change, [start an issue](https://github.com/r3dbars/tooldrawer/issues). Read [how we design a tool](docs/app-design.md) and [how the pieces fit](docs/architecture.md). Keep each change about one job. A useful control helps someone make, check or keep the result.

## Check the change

While you work, use `npm run check:fast -- --base upstream/dev` to pick tests for your changes. This keeps unrelated differences between your fork's `main` and the project's `dev` out of the selection.

Run the full check from the root. It builds the app and runs tests, including a local Worker. You won’t need deployment keys. The first run needs the network, because it downloads the speech and photo models, under 100 MB. If you have ffmpeg and a Chrome that can save MP4, it also tries the real video tools and downloads their models, over half a gigabyte. The check keeps its scores outside the repo, in `~/.local/share/tooldrawer-loop`.

```sh
npm run check
```

For a browser change, pick a matching flow. If you're starting from a fresh checkout and haven't run either check, run `npm run build:ui` before listing tests so the generated pages exist. Give each run its own free port. This example checks playback and the exported recording.

```sh
npm run qa -- --list
QA_PORT=18941 npm run qa -- tests/qa/voice.spec.mjs --grep "pause, resume, export"
```

See [what to test](docs/tool-quality.md) for models and new tools.

## Share the patch

Review `git diff` and `git status`. Stage only the files you meant to change. For a new file, add it by name before committing. Leave weights, recordings, downloaded results, traces, caches and credentials out of Git. Commits are public and carry your name and email, so consider [GitHub’s no-reply address](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address).

```sh
git add -p
git commit -m "Describe the change in a sentence"
git push -u origin fix-sample
```

Open a pull request from your fork to `r3dbars/tooldrawer` on `dev`. Link the issue and describe what changed for the person using it. Include your device, checks, any skips and a safe screenshot if it helps. If `dev` moves, run `git fetch upstream dev`, merge `upstream/dev` into your branch and run the check again.

A maintainer reads the change before merging it. Automatic checks may wait for a maintainer to approve them. They need no secrets and publish nothing. Mention any change to a workflow, install script or dependency, because those get a closer look. If you pushed a password or token by mistake, revoke it first, then [write privately](SECURITY.md). Deleting the commit is not enough.

Be kind in reviews. Explain what you tried and what you saw. If you disagree, share a case the other person can try.
