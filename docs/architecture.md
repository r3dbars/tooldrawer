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
2. **Open the panel.** The [Worker](../src/worker/index.js) handles `tools/call`. Try `transcribe_audio` with `{}`. The reply tells the client which panel to show and includes a `webUrl`. No recording has changed hands. The [embedded app](../src/ui/embedded.js) handles the chat side.
3. **Choose the recording.** The [transcription panel](../src/tools/transcribe.js) accepts a file or microphone input. Trace long clips through [chunk handling](../src/tools/transcribe-chunks.js) and model execution through the [engine runtime](../src/tools/engine-runtime.js). The original stays available for replay.
4. **Check the words.** Listen to the number or name you care about. Edit the transcript, copy it or download TXT. If you send text to chat, it can become part of the assistant’s context. Saving through a host can also give it the exported file.

For a script, run `npx -y tooldrawer transcribe kite.wav --format srt -o kite.srt`. The [command parser](../packages/tooldrawer/src/cli.mjs) and [local MCP server](../packages/tooldrawer/src/mcp-server.mjs) both call the [Node implementation](../packages/tooldrawer/src/tools/transcribe.mjs). Inspect the first cue in the SRT. Open the recording and check the cue against the sound.

## What gets downloaded?

| Job | Model or library | A useful check |
| --- | --- | --- |
| Text to Speech | [Kokoro 82M](../public/licenses/kokoro.txt) | Change one sentence. Listen across the edit and check the end of the WAV. |
| Speech to Text | [Moonshine Tiny](../public/licenses/moonshine.txt) | Replay a name or a date. English speech is the target. |
| Clean Up Audio | [RNNoise](../public/licenses/compact.txt) | Switch versions during a quiet syllable. A quieter recording can still lose speech. |
| Remove Fillers & Pauses | [Cohere Transcribe 2 Nano and smaller sound models](edit-video.md#model-files) | Play across each cut. Listen for a clipped word and watch for a jump in the picture. |
| Reframe Video | [LR-ASD and smaller picture models](reframe-video.md#model-files) | Step through the cuts. Check that the frame follows the person who is talking. |
| Background Remover | [OR-MBG](../src/tools/model-files.json) | Check hair or a thin cable over white and dark backgrounds. |
| Image Upscaler | [Super Resolution 10](../src/tools/compact-worker.js) | Compare small lettering at 100%. Added detail can change a letter. |

The browser and CLI have separate caches. Running one won’t prepare the other. Browsers can evict stored models. The CLI offers [cache preparation and offline runs](agent-cli.md#model-caching-and-sha-256-verification).

For files in the [model manifest](../src/tools/model-files.json), [delivery](../src/tools/delivery.js) checks the pinned content. A smaller transfer and a smaller model in memory are different measurements. For example, the [Kokoro decoder](../src/tools/kokoro-compact.js) reconstructs weights before use. Compare the [compression method](model-compression.md) with [what benchmarks measure](model-benchmarks.md#what-the-benchmark-cannot-measure).

Image Upscaler takes a different path. Its [browser worker](../src/tools/compact-worker.js) caches by a URL pinned to a Hugging Face revision. Its [Node loader](../packages/tooldrawer/src/core/assets.mjs) has a [separate digest pin](../packages/tooldrawer/src/core/origin-models.json). See [model delivery](model-delivery.md) before changing either.

Remove Fillers & Pauses keeps its own pins. Its [worker](../src/tools/edit-video/worker.js) fetches each model from Hugging Face or PyPI, checks the hash and saves it in the browser. There is no mirror copy. The [`edit-video` command](agent-cli.md#remove-fillers-and-pauses-locally) uses the same pins and makes the automatic cuts only. See [how it finds a cut](edit-video.md#how-it-finds-a-cut). Reframe Video works the same way with [its own pins](reframe-video.md#model-files).

## Why a sample can play so quickly

Text to Speech can play a matching [sample recording](../src/tools/voice-samples.js) while the model loads. To check synthesis, type a new sentence. For a long script, listen for gaps as the [streaming code](../src/tools/voice-stream.mjs) prepares more speech. Then edit one sentence and try again. The open page can reuse unchanged work. A reload can keep the downloaded model while losing the takes.

Measure time to first sound, pauses during playback and time to a complete export separately. The first word can sound great even when the second sentence arrives late. See [voice verification](voice-verification.md) and the [runtime plan](local-runtime-plan.md).

## Check the live contract

- [Health](https://tooldrawer.app/health) identifies the running release and catalog. [Tool schemas](https://tooldrawer.app/tools.json) and the [server card](https://tooldrawer.app/mcp/server-card) describe what an agent can call.
- [Agent index](https://tooldrawer.app/llms.txt) and [Text to Speech in Markdown](https://tooldrawer.app/voice.md) show what a client can read without rendering the page.
- [Telemetry rules](telemetry.md#rules) cover fixed labels, counts and timings. The [privacy page](https://tooldrawer.app/privacy) explains site diagnostics and how to turn them off. CLI reporting is opt-in.

When a command works but a panel fails, test the [standalone page](browser-qa.md), [simulated host](mcp-tools.md) and [signed-in client](host-acceptance.md) separately. Each has its own restrictions on workers, downloads and storage.
