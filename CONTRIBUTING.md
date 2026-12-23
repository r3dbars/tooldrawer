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

The public repo is a snapshot of the released app. It has one branch, `main`. Development happens separately. To propose a patch, [fork the public repo](https://github.com/r3dbars/tooldrawer/fork) and work on a branch in **your fork**. The maintainer can bring the change into development for a future snapshot. A merged development change and a live release are separate steps.

For a typo, use GitHub’s pencil icon and preview the change. For code, install Node.js 24 or 26, npm, [Bun](https://bun.sh/) at the [pinned version](.bun-version) and Chrome. The checks run on macOS and Linux. On Windows, work inside WSL. Replace YOUR-USERNAME with your GitHub name.

```sh
git clone https://github.com/YOUR-USERNAME/tooldrawer.git
cd tooldrawer
git switch -c fix-sample
npm ci
npm ci --prefix packages/tooldrawer
npm run dev -- --ip 127.0.0.1 --port 18735 --local-upstream 127.0.0.1:18735 --inspector-port 0
```

Open [your local copy](http://127.0.0.1:18735/voice). Press **Play** and watch the highlighted words move. If the port is busy, change both copies of 18735 and open the matching address. Stop the preview with Ctrl+C.

## Pick a small first change

| What you noticed | Where to look | How to check |
| --- | --- | --- |
| A guide uses a different word from the button | [Tool guides](src/guides.js) | Read the instructions beside the running tool. |
| A keyboard shortcut stops working | `onKeydown` in [voice.js](src/tools/voice.js) and [its tests](tests/qa/voice.spec.mjs) | Repeat the same keys without touching the mouse. |
| A CLI example is wrong | [Command catalog](packages/tooldrawer/src/catalog.mjs) | Run the [checkout version](docs/agent-cli.md#running-from-a-local-checkout) and open the file. |

Before a bigger change, [start an issue](https://github.com/r3dbars/tooldrawer/issues). Read [how we design a tool](docs/app-design.md) and [how the pieces fit](docs/architecture.md). Keep each change about one job. A useful control helps someone make, check or keep the result.

## Check the change

Run the full check from the root. It builds the app and runs tests, including a local Worker. You won’t need deployment keys. The first run needs the network, because it downloads the speech and photo models, under 100 MB. If you have ffmpeg and a Chrome that can save MP4, it also tries the real video tools and downloads their models, over half a gigabyte. The check keeps its scores outside the repo, in `~/.local/share/tooldrawer-loop`.

```sh
npm run check
```

For a browser change, pick a matching flow. Give each run its own free port. This example checks playback and the exported recording.

```sh
npm run qa -- --list
QA_PORT=18941 npm run qa -- tests/qa/voice.spec.mjs --grep "pause, resume, export"
```

See [what to test](docs/tool-quality.md) for models and new tools.

## Share the patch

Review `git diff` and `git status`. Stage only the files you meant to change. For a new file, add it by name before committing. Leave weights, recordings, downloaded results, traces, caches and credentials out of Git.

```sh
git add -p
git commit -m "Describe the change in a sentence"
git push -u origin fix-sample
```

Open a pull request from your fork to `r3dbars/tooldrawer` on `main`. Link the issue and describe what changed for the person using it. Include your device, checks, any skips and a safe screenshot if it helps. If a new release lands, compare your patch with the latest snapshot.

Be kind in reviews. Explain what you tried and what you saw. If you disagree, share a case the other person can try.
