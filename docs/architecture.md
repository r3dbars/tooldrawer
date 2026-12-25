# Where does the work happen?

Start with a recording called `kite.wav`. A person in chat wants to play it beside the transcript. A script wants to write subtitles to disk. Both can use Moonshine Tiny. The difference is who can open the file and who gets the result.

```mermaid
flowchart TD
  A[Chat request] -->|Tool name and arguments| B[Hosted MCP server]
  B -->|Panel or link| C[Browser on your device]
  W[Website] --> C
  F[File you choose] --> C
  C -->|Local inference| D[Review and save]
  D -. Share if you choose .-> A
  E[Terminal or local MCP client] --> G[Node.js on the machine with the file]
  G -->|Local inference| H[File or command output]
  H --> E
```

## Follow a voice memo

1. **Find the tool.** The [website list](../src/website.js) gives Speech to Text its name. The [registry](../src/tools/registry.js) connects `transcribe` to `/transcribe` and the hosted call `transcribe_audio`. The [catalog](../src/worker/catalog.js) supplies the Worker with the tool definition.
2. **Open the panel.** The [MCP server](../src/worker/mcp.js) handles `tools/call`. Try `transcribe_audio` with `{}`. The reply tells the client which panel to show and includes a `webUrl`. No recording has changed hands. The [embedded app](../src/ui/embedded.js) handles the chat side.
3. **Choose the recording.** The [transcription panel](../src/tools/transcribe.js) accepts a file or microphone input. Trace long clips through [chunk handling](../src/tools/transcribe-chunks.js) and model execution through the [engine runtime](../src/tools/engine-runtime.js). The original stays available for replay.
4. **Check the words.** Listen to the number or name you care about. Edit the transcript, copy it or download TXT. If you send text to chat, it can become part of the assistant’s context. Saving through a host can also give it the exported file.

For a script, run `npx -y tooldrawer transcribe kite.wav --format srt -o kite.srt`. The [command parser](../packages/tooldrawer/src/cli.mjs) and [local MCP server](../packages/tooldrawer/src/mcp-server.mjs) both call the [Node implementation](../packages/tooldrawer/src/tools/transcribe.mjs). Inspect the first cue in the SRT. Open the recording and check the cue against the sound.

## Which folder may import which

The page, the chat card, the Worker and the npm package are built separately. These rules keep server code out of downloads, browser code off the server and the package complete on its own.

- Nothing in `src` imports from `scripts` or `tests`.
- `src/tools` and `src/ui` may import from each other. Neither imports from `src/worker`.
- `src/worker` may import from `src/tools` but never from `src/ui`. It also reads the agent skills from the npm package, in `packages/tooldrawer/src/skills.mjs`.
- `src/telemetry` imports from neither `src/ui` nor `src/worker`.
- `bin` and `src` in `packages/tooldrawer` import nothing outside that folder. `node scripts/sync-cli-shared.mjs` copies in the code they share with the app.

`tests/source-rules.test.mjs` checks this and lists the few older imports that break it. Do not add to that list. One of them can surprise you: `src/tools/intent.js` uses `src/worker/catalog.js`, so a change to that catalog also changes what the browser downloads.

## What gets downloaded?

| Job | Model or library | A useful check |
| --- | --- | --- |
| Text to Speech | [Kokoro 82M](../public/licenses/kokoro.txt) | Change one sentence. Listen across the edit and check the end of the WAV. |
| Speech to Text | [Moonshine Tiny](../public/licenses/moonshine.txt) | Replay a name or a date. English speech is the target. |
| Clean Up Audio | [RNNoise](../public/licenses/compact.txt) | Switch versions during a quiet syllable. A quieter recording can still lose speech. |
| Remove Fillers & Pauses | [Cohere Transcribe 2 Nano and smaller sound models](edit-video.md#model-files) | Play across each cut. Listen for a clipped word and watch for a jump in the picture. |
| Add Captions | [Cohere Transcribe 2 Nano](edit-video.md#model-files) | Watch a fast sentence. Each word should appear as you hear it. |
| Reframe Video | [LR-ASD and smaller picture models](reframe-video.md#model-files) | Step through the cuts. Check that the frame follows the person who is talking. |
| Background Remover | [OR-MBG](../src/tools/model-files.json) | Check hair or a thin cable over white and dark backgrounds. |
| Image Upscaler | On the website [Real-ESRGAN General x4v3](../src/tools/upscale-model.json), in chat and the CLI [Super Resolution 10](../src/tools/compact-worker.js) | Compare small lettering at 100%. Added detail can change a letter. |

The browser and CLI have separate caches. Running one won’t prepare the other. Browsers can evict stored models. The website also keeps its own pages and code, so a tool that has been ready once [opens without a connection](model-delivery.md#without-a-connection). The CLI offers [cache preparation and offline runs](agent-cli.md#model-caching-and-sha-256-verification).

For files in the [model manifest](../src/tools/model-files.json), [delivery](../src/tools/delivery.js) checks the pinned content. A smaller transfer and a smaller model in memory are different measurements. For example, the [Kokoro decoder](../src/tools/kokoro-compact.js) reconstructs weights before use. Compare the [compression method](model-compression.md) with [what benchmarks measure](model-benchmarks.md#what-the-benchmark-cannot-measure).

Image Upscaler takes a different path. The website's model makes a photo four times as large. The one in chat and the CLI is a fraction of the size and makes it three times as large. The same [browser worker](../src/tools/compact-worker.js) runs either one and caches it by a URL pinned to a Hugging Face revision. The [Node loader](../packages/tooldrawer/src/core/assets.mjs) has a [separate digest pin](../packages/tooldrawer/src/core/origin-models.json). See [model delivery](model-delivery.md) before changing either.

Remove Fillers & Pauses keeps its own pins. Its [worker](../src/tools/edit-video/worker.js) fetches each model from Hugging Face or PyPI, checks the hash and saves it in the browser. There is no mirror copy. The [`edit-video` command](agent-cli.md#remove-fillers-and-pauses-locally) uses the same pins and makes the automatic cuts only. See [how it finds a cut](edit-video.md#how-it-finds-a-cut). Reframe Video works the same way with [its own pins](reframe-video.md#model-files).

## Why a sample can play so quickly

Text to Speech can play a matching [sample recording](../src/tools/voice-samples.js) while the model loads. To check synthesis, type a new sentence. For a long script, listen for gaps as the [streaming code](../src/tools/voice-stream.mjs) prepares more speech. Then edit one sentence and try again. The open page can reuse unchanged work. A reload can keep the downloaded model while losing the takes.

Measure time to first sound, pauses during playback and time to a complete export separately. The first word can sound great even when the second sentence arrives late. See [voice verification](voice-verification.md) and the [runtime plan](local-runtime-plan.md).

## Check the live contract

- [Health](https://tooldrawer.app/health) identifies the running release and catalog. [Tool schemas](https://tooldrawer.app/tools.json) and the [server card](https://tooldrawer.app/mcp/server-card) describe what an agent can call.
- [Agent index](https://tooldrawer.app/llms.txt) and [Text to Speech in Markdown](https://tooldrawer.app/voice.md) show what a client can read without rendering the page.
- [Telemetry rules](telemetry.md#rules) cover fixed labels, counts and timings. The [privacy page](https://tooldrawer.app/privacy) explains site diagnostics and how to turn them off. CLI reporting is opt-in.

When a command works but a panel fails, test the [standalone page](browser-qa.md), [simulated host](mcp-tools.md) and [signed-in client](host-acceptance.md) separately. Each has its own restrictions on workers, downloads and storage.
