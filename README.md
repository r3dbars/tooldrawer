# ToolDrawer

[Make a voiceover](https://tooldrawer.app/voice), [transcribe a recording](https://tooldrawer.app/transcribe) or [remove a photo background](https://tooldrawer.app/cutout). Open a sample or use your own file. The tools run on your device for free, with no account.

[All six browser tools](https://tooldrawer.app/tools) · [Connect a chat app](#connect-tooldrawer) · [Use the CLI](docs/agent-cli.md)

[![Text to Speech: paste a script, pick a voice, follow the words as it plays and save a WAV. Plays a 31-second demo.](public/listing/voiceover-demo-poster.webp)](https://tooldrawer.app/listing/voiceover-demo.mp4)

I built ToolDrawer because downloading a model and getting it to do something useful are two different jobs. If you want to hear your draft, you should be able to paste it on your phone and press Play. I’ll take care of getting the model to run.

Choose private files inside the panel. Chat text and tool arguments can reach the chat provider and hosted MCP endpoint. For private narration, open Text to Speech first and paste the draft into the panel.

## Choose a tool

| Open in a browser | Full hosted MCP call | What you can keep |
| --- | --- | --- |
| [Text to speech](https://tooldrawer.app/voice) | `read_aloud` with the script | [Narration as a WAV](https://tooldrawer.app/free-text-to-speech) |
| [Background remover](https://tooldrawer.app/cutout) | `cutout` | Transparent PNG |
| [Image upscaler](https://tooldrawer.app/upscale) | `upscale` | [PNG up to 3× the original dimensions](https://tooldrawer.app/upscale-small-image) |
| [Audio enhancer](https://tooldrawer.app/clean-audio) | `clean_audio` | 48 kHz mono WAV |
| [Speech to text](https://tooldrawer.app/transcribe) | `transcribe_audio` | [English transcript as TXT](https://tooldrawer.app/free-transcription) |
| [YouTube Transcript](https://tooldrawer.app/youtube) | Browser, CLI and local MCP only | Transcript with timestamps |

Connect to `https://tooldrawer.app/mcp` for the five hosted tools. The focused Claude directory connector has a smaller selection. A hosted call opens a panel or gives you a link. Choose your file in the panel and save the result there. For a script that needs to read and write files unattended, use the [local CLI](docs/agent-cli.md).

<details>
<summary>Two walkthroughs for product videos and interview notes</summary>

**Prepare a product photo and voiceover.** [Remove the photo background](https://tooldrawer.app/remove-background), check the edges against **Dark**, then switch back to **Transparent** and choose **Save transparent PNG**. For a small cutout, choose **Upscale transparent PNG** and check the enlarged image at 100% before saving. [Make a voiceover](https://tooldrawer.app/ai-voiceover) from your script, listen to the take and save the WAV. Bring the PNG and WAV into your video editor.

**Turn a noisy interview into notes.** [Clean up the recording](https://tooldrawer.app/remove-background-noise) even if speech starts right away. Switch between **Original** and **Cleaned** to check the quiet words. Choose **Save clean WAV** to keep the audio. Under **More options**, select **Transcribe** to get the English transcript. Replay names and numbers before you save the text.

</details>

## Quick start

**Add it to your editor.** Each button opens the editor's own review dialog. Nothing installs until you confirm.

[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=tooldrawer&config=eyJ1cmwiOiJodHRwczovL3Rvb2xkcmF3ZXIuYXBwL21jcCJ9)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_ToolDrawer-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Ftooldrawer.app%252Fmcp%2522%257D)
[![Install in VS Code Insiders](https://img.shields.io/badge/VS_Code_Insiders-Install_ToolDrawer-24bfa5?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522tooldrawer%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Ftooldrawer.app%252Fmcp%2522%257D)

**Run ten tools on local files** from a terminal or coding agent. Needs Node.js 20.10 or newer:

```sh
npx -y tooldrawer speak "Deployment finished." -o done.wav   # one command
npx -y tooldrawer mcp                                          # local stdio MCP server
```

## Supported Tools

The [website](https://tooldrawer.app/tools) has six tools for speech, images and YouTube captions. Search there for a task like “remove background noise.” For document and spreadsheet tasks, use the full MCP connector.

<details>
<summary>Hosted tools, file formats and limits</summary>

The full hosted connector has 45 panels available through 38 tool calls and two more calls for discovery and routing, `find_tool` and `open_tool`.

- **Text to Speech (`read_aloud`):** Natural voice reader powered by `Kokoro-82M` (about 35 MB on CPU or 32 MB on WebGPU, cached once in your browser). The hosted call accepts 8 Kokoro voice IDs (`af_heart`, `af_bella`, `af_nova`, `af_sky`, `am_michael`, `am_adam`, `bf_emma`, `bm_george`). The panel offers word-by-word follow-along, real PCM waveform scrubbing, speed controls, in-memory take caching, and WAV export. After trying a sample, choose **Undo** to restore your draft and narrator.
- **Audio Transcriber (`transcribe_audio`):** Private audio transcription powered by `Moonshine-Tiny` (~50 MB, cached once in your browser). Record directly from your microphone or drop MP3, M4A, WAV, OGG, WebM, and MP4 files with chunked timestamps, one-click handoff to Text to Speech, and optional transcript sharing.

YouTube Transcript is on the website and the CLI. Neither hosted connector offers it, because it looks up captions on YouTube. For YouTube, open [YouTube Transcript](https://tooldrawer.app/youtube), paste a video link and the lookup starts. For a typed or prefilled link, press **Get transcript**. With the local MCP server (`npx -y tooldrawer mcp`), pass the link to `youtube_transcript`. The panel searches existing captions, links each timestamp to the video and lets you copy, save or share the full transcript. It prefers manual English captions, then automatic English, then an available language. If YouTube blocks the hosted lookup, open the video, select **Show transcript** in its description and copy the text with timestamps. In ToolDrawer, select **Paste a transcript**. Timestamped text opens immediately. For plain text, select **Use pasted transcript**. Pasted text is processed locally.

**Without captions**, open the video in desktop Chrome or Edge. In the [YouTube Transcript tool](https://tooldrawer.app/youtube), choose **Record tab audio instead → Choose tab**. Select the video tab, enable **Share tab audio**, then play the part you have permission to record. Stop sharing to transcribe it on your device. The first use downloads about 50 MB for English speech recognition. Recording takes playback time and stops after 30 minutes. Times start at the beginning of the recording. The browser asks to share a tab, but ToolDrawer stops its video track immediately and records only audio. Use **Discard** to stop without transcribing. On phones, you can also select **Audio** to transcribe your own file.

In Transcribe and Extract, **Check a quote** highlights a matching passage and flags differences in spacing or quotation marks. Matching is case-sensitive. Verify the passage against the original recording or document because transcription and OCR can introduce errors.

For “Open ToolDrawer”, call `open_tool` with `{"tool_id":"home"}`. The library supports search, favorites and recent tools. Use the logo to return to it. The focused directory candidate at `https://tooldrawer.app/mcp/claude` uses the same protocol with 16 tools plus search and routing. Public directory approval is separate from hosting.

### File tools

For these file tools, replace hyphens in the ID with underscores to get the direct MCP call. For example, `fit-thread` uses `fit_thread`. Seven open through a sibling call with a `mode` instead: `clip-proof` is `clip` with `{"mode":"context"}`, `grab` is `cutout` with `object`, `handwriting` is `extract` with `handwriting`, `compare-estimates` is `compare` with `estimates`, `feedback` is `cluster` with `feedback`, `find-screenshot` is `find_source` with `screenshots` and `bleep` is `edit_audio` with `mute`. Their old call names still work. Use `find_tool` to discover a tool and `open_tool` with its ID to open the local panel. Each ID also has a standalone route at `/<id>`. Choose files **inside the tool**. Files attached to a chat are subject to the chat provider's own policies. In hosts that restrict downloads, workers, or recording, open the standalone route instead.

| ID | Input and output |
| --- | --- |
| `find-source` | Find exact passages and related wording with page references. Quoted passages with source labels. Related wording can disagree with your question. Read the entire passage. |
| `private-copy` | Replace names and contact details with consistent aliases across files. Editable copy with aliases. Names can be missed. The restore key disappears when you start over. |
| `clip-proof` | Find a spoken promise and save the quote with surrounding audio. WAV and a timestamped quote. English speech. Listen to the original before citing a quote. |
| `missing-receipts` | Match receipts to a card statement and flag unmatched charges. Exceptions CSV. Use Date, Merchant and Amount headers. Use one currency or specify a Currency column. |
| `blur-faces` | Hide faces in a set of photos and choose who stays visible. Flattened PNG copies. Inspect every photo. Use solid blocks for sensitive material. |
| `support-ticket` | Turn screenshots into ordered steps and an editable bug report. Text report. Only text is included. Check account details before sharing. |
| `compare-estimates` | Check competing bids for missing work and exclusions. Scope comparison with source lines. Review two to four estimates. Unclear items may have a cost. |
| `speaker-turns` | Review speaker turns and keep just one side of a conversation. Speaker transcript. Two speakers, short English clips. Speaker labels are estimates and can switch. |
| `product-photos` | Center products on matching white squares for a shop. 1200 × 1200 PNGs. One product per photo. Check transparent items and fine edges. |
| `searchable-pdf` | Combine scans into a PDF with selectable words. PDF with a text layer. English OCR may miss words. This preserves visible content and is unsuitable for redaction. |
| `bleep` | Mute or bleep sensitive words in a recording. Edited WAV. Review the full audio before sharing. Automatic timing may miss speech. |
| `clean-contacts` | Merge duplicate contacts and choose which details to keep. Cleaned CSV and merge history. Use a header row with a name or email column. Suggestions may refer to different people. |
| `feedback` | Group survey responses and keep the original row numbers and quotes. Grouped quotes with counts. Use 2 to 120 English responses, one per line. |
| `translate-subtitles` | Translate Spanish captions into English without changing cue times. Timed SRT or VTT. Use Spanish SRT or WebVTT with up to 150 cues. Review any idioms. |
| `edit-audio` | Cross out words to cut false starts and fillers from audio. Edited WAV. English only. Check the joins around short or overlapping words. |
| `fill-forms` | Reuse answers across fillable PDF forms. Completed PDFs. Standard text fields only. Signatures, scanned forms and submission are excluded. |
| `find-screenshot` | Search screenshots by visible words and related phrases. Selected text excerpts. Search uses recognized English text. Colors and shapes alone are insufficient. |
| `handwriting` | Read handwritten lines and correct the text beside the photo. Editable text. Use clear English handwriting. Crop one horizontal line at a time. |
| `listening-queue` | Choose sections from several documents and hear them in order. Narrated WAV chapters. English speech. Keep each section short for faster playback. |
| `find-sound` | Locate applause, laughter and other sounds on a timeline. WAV clips. Sound labels are predictions. Check by ear before using a clip. |
| `redact` | Review suggested masks on a screenshot or PDF, tap words or drag to add masks, and save a flattened PNG or multi-page PDF. Pasted text exports as TXT. Check every page manually. |
| `clean-audio` | Compare the original and cleaned audio, optionally shorten long pauses, then save the selected version as a mono WAV or open it in Transcribe. |
| `cutout` | Save an OR-MBG cutout as a transparent PNG or export it on a white or dark background. |
| `extract` | Open a PDF or image, edit the extracted text, save TXT, read aloud or redact. |
| `spreadsheet` | Edit receipt fields or table cells, undo a row or column deletion, and export CSV. Amounts and column boundaries are estimates. |
| `caption` | Review English Whisper captions, save TXT, SRT or VTT, or render a captioned MP4/WebM in real time on supported browsers. Keep the tab visible. |
| `audiobook` | Review PDF or pasted text, choose a Kokoro narrator, and generate chapter WAVs or one full WAV. Select up to 30,000 characters per part. |
| `clip` | Find English speech by phrase, preview and refine the selection, then save a mono WAV. |
| `trace` | Turn a photo into a coloring sheet and save it as PNG or printable PDF. |
| `erase` | Brush over a distraction, review the replacement and save the edited PNG. |
| `compare` | Compare two versions of a document and export the suggested changes as TXT. Check paired lines against the originals. |
| `client-check` | Enter the intended client and review possible leftover names in a proposal. Verify the recipient yourself before sending. |
| `fit-thread` | Select relevant excerpts from a conversation, review corrections and export TXT within a character budget. |
| `upscale` | Enlarge a small photo 3×, inspect edges at full size and save PNG. Up to 600,000 pixels and 1,024 pixels per side. |
| `cluster` | Group 2 to 120 English notes by topic. Edit headings or move lines before copying or saving TXT. |
| `dumpling` | Use a selfie or short video to animate a dumpling sticker and save a GIF. |

Printed-text recognition uses English Tesseract. PDF text is extracted directly when available. Redact renders each PDF page before OCR to avoid retaining the original text layer. The tools run in browser memory. Large media, long recordings and complex scans can exceed phone memory. The sample audio and video use locally synthesized Kokoro narration. The noise sample adds synthetic pink noise.

Run `npm run qa` for real browser and simulated MCP host tests. See [browser QA](docs/browser-qa.md) for individual reproduction commands, downloadable output verification, screenshots and traces.

</details>

## Connect ToolDrawer

### Hosted MCP Connector URL

Add this URL as a custom remote MCP connector (no auth or API key required):

```
https://tooldrawer.app/mcp
```

- [Connect Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=ToolDrawer&connectorUrl=https%3A%2F%2Ftooldrawer.app%2Fmcp). Review the prefilled URL, choose No sign-in and confirm. Workspace permissions apply.
- [ChatGPT Plugins](https://chatgpt.com/plugins) on the web. Choose **+ → Add custom MCP server**, use the hosted URL with no authentication, review the permissions and install if eligible.
- **Claude Code** uses `claude mcp add --transport http --scope user tooldrawer https://tooldrawer.app/mcp`.
- **Codex CLI** uses `codex mcp add tooldrawer --url https://tooldrawer.app/mcp`.
- **Gemini CLI** uses `gemini mcp add -s user --transport http tooldrawer https://tooldrawer.app/mcp`.
- **Cursor and VS Code:** use the install buttons in [Quick start](#quick-start).
- **Claude Desktop, Windsurf, Goose, LM Studio, Cline and Zed:** the exact file, entry or one-click link for each, for the hosted and local servers where the client supports them, is in [install links](docs/listings/install-links.md#links-by-client). Every entry there is checked against the client's own docs, and the Claude Code, Codex and Cursor entries were run on a test machine.

In clients that do not render interactive MCP Apps inline, each interactive tool returns a clickable `webUrl` for its standalone panel.

All six homepage tools work in the browser, the CLI and the local MCP server. To enlarge an image, run `npx -y tooldrawer upscale photo.jpg -o enlarged.png`.

Coding agents with a terminal can also run ten tools on local files with `npx -y tooldrawer` or the local stdio server `npx -y tooldrawer mcp`: `speak`, `transcribe`, `cutout`, `clean_audio`, `upscale`, `ocr`, `redact`, `youtube_transcript`, `convert_image` and `image_info`. The [npm package](https://www.npmjs.com/package/tooldrawer) is public at 0.6.0 and needs Node.js 20.10 or later. See the [CLI and local MCP guide](docs/agent-cli.md). [Copy setup commands for your editor or terminal](https://tooldrawer.app/install). An agent setting ToolDrawer up for someone can follow [llms-install.md](llms-install.md).

Run `npm run package:plugin` to build `dist/tooldrawer-plugin.zip` for Codex and private installs. Reserve `dist/tooldrawer-openai-review.zip` for public directory review. [Directory submission and client acceptance](docs/connector-submission.md) are separate from running a custom connector.

### Standalone Web App & Pages

- App home: `https://tooldrawer.app/`
- Text to Speech: `https://tooldrawer.app/voice`
- Speech to Text: `https://tooldrawer.app/transcribe`
- YouTube Transcript: `https://tooldrawer.app/youtube`
- Documentation: `https://tooldrawer.app/docs`
- Privacy Policy: `https://tooldrawer.app/privacy`
- Terms of Use: `https://tooldrawer.app/terms`
- Agent index and complete reference at `/llms.txt` and `/llms-full.txt`
- Links that open a tool with the input loaded, for agents with nothing connected: `/voice#text=<percent-encoded text>` and `/youtube#youtube=<video ID>`. The format is in `/llms.txt` and each tool's guide.
- Markdown guides at each tool path plus `.md`, such as `/voice.md`. Request `Accept: text/markdown` on the tool URL for the same guide. HTML wins ties.
- Experimental MCP discovery through `/.well-known/ai-catalog.json` and `/mcp/server-card`
- Downloadable agent skill listed with its SHA-256 digest at `/.well-known/agent-skills/index.json`
- Live tools and MCP input schemas: `/tools.json`
- Public search pages: `/sitemap.xml`, advertised in `/robots.txt`

Each live tool has a guide in `src/guides.js`. The Worker renders it before JavaScript runs. Run `npm run check` to verify search metadata and MCP schema parity, then `npm run qa -- tests/qa/design/` for navigation and mobile checks. See [search measurement](docs/search-measurement.md) for indexing and referral checks.

### Listings

[![ToolDrawer MCP server](https://glama.ai/mcp/servers/r3dbars/tooldrawer/badges/score.svg)](https://glama.ai/mcp/servers/r3dbars/tooldrawer)
[![ToolDrawer MCP connector](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer)

On [ToolDrawer's Glama page](https://glama.ai/mcp/servers/r3dbars/tooldrawer) you can browse the server's tools, check its quality score and try it online with the [MCP Inspector](https://glama.ai/mcp/inspector) before installing anything.

The official MCP Registry lists ToolDrawer as `io.github.r3dbars/tooldrawer`. It is not yet in the Claude Connectors Directory or the ChatGPT plugin directory. `server.json` is the registry manifest, published by the manual **Publish ToolDrawer to the MCP Registry** workflow after a release. Current status, listing copy and the steps for each directory are in [distribution](docs/distribution.md) and [directory submission](docs/connector-submission.md).

## Privacy Policy

The full live privacy policy is available at `https://tooldrawer.app/privacy`.

- **Inputs**. Files selected in a tool stay on the device for processing. Your chat provider receives what you put in chat. The hosted MCP endpoint receives tool arguments, including `find_tool` queries and draft text. Check prefilled links for private text before sharing.
- **Sharing**. **Send to chat** adds result text and related details to the assistant’s context, sometimes without a visible message. **Save via chat app** gives the host the exported file. **Stop waiting** may leave that transfer running. Use the standalone site to keep files outside chat.
- **Accounts and measurement**. No ToolDrawer login or API key is required. Cloudflare can collect page performance data. ToolDrawer does not use advertising pixels or session recorders.
- **Model downloads** come from Cloudflare R2 at `models.tooldrawer.app`. Hugging Face and jsDelivr provide backup downloads. jsDelivr also supplies the runtime modules. The optional sample clip comes from Hugging Face. Browser settings and free space determine whether cached models survive between visits.
- **YouTube**. Pasting a video link or pressing **Get transcript** sends the video ID to ToolDrawer for an online lookup. ToolDrawer requests public captions directly from YouTube. See [private caption origin](docs/caption-origin.md) for server setup. The browser loads the thumbnail from YouTube. No video or audio is downloaded for the lookup.
- **Microphone**. Audio Transcriber requests access when you press **Record** and transcribes the recording on your device.
- **Contact:** Reach out at `hello@tooldrawer.app` or visit [ToolDrawer support](https://tooldrawer.app/support).

## Audio performance

The [local model benchmark report](docs/model-benchmarks.md) compares download size, latency, memory use and quality for speech, OCR, cutouts and audio cleanup using synthetic samples in desktop Chrome.

Opening Text to Speech starts preparing speech locally. Data Saver and 2G or 3G connections wait for Play. In a chat panel, a model this browser already downloaded starts loading before the chat names its tool, and stops if another tool opens. Once the voice is ready, the panel renders the start of the chat's script so Play can start at once. It stops when the measured pace shows the rest will keep up without a gap: after the first sentence on a fast device, later on a slower one, and after at most 30 seconds of speech. Play takes over after the sentence in progress. Scripts of two or more sentences start playing as soon as the measured pace shows the rest will keep up. That audio stays in memory and is identical to what Play would render. The panel stays editable during loading. The four built-in scripts have recordings for each of the eight voices. Play uses the matching recording while Kokoro loads. If a clip is unavailable, Play falls back to local synthesis. For custom text, “Listen with” uses a local English system voice when available. Play and WAV export use the selected narrator. Cancel stops the download. Restricted chat frames wait for a user action.

On capable desktops and iPhones Text to Speech prefers the WebGPU version (about 32 MB to download). Automatic mode reuses cached CPU weights if the GPU model is missing. Android phones, tablets, low-memory devices and browsers without hardware WebGPU use the CPU version (about 35 MB). Claude panels on iPhone and iPad still load the original 92 MB CPU or 326 MB WebGPU files. Advanced settings let people override the default. In automatic mode Text to Speech remembers processing time per second of speech for each version used in that browser. It prefers CPU if measured at least 15% faster and avoids WebGPU for a day after an automatic fallback. These local measurements contain no script or audio. Both half-precision variants produced invalid output in testing on Apple Metal. Moonshine uses quantized WebAssembly because it was faster in the sample transcription test.

Editing a passage reuses unchanged sentences from recent takes with the same voice and model. These takes stay in memory for the current page. Switching tools preserves drafts. A full reload clears the takes but can reuse downloaded models.

The standalone pages enable cross-origin isolation for threaded WebAssembly. Chat clients control their own isolation and worker policies. If a host blocks workers, inference can run on the page thread and may affect responsiveness. Model delivery times out a stalled network read after 12 seconds. The engine also stops loading after 60 seconds without progress. Each inference step has a 90-second limit. Cancellation terminates the worker, and a failed GPU computation can retry once on the CPU. A chat host running inference on the page thread cannot interrupt a synchronous calculation.

Run `npm test` for the offline checks. After `npm ci`, start the site with `npm run dev`, then run the following with Google Chrome installed.

```bash
node tests/audio-bench.mjs http://127.0.0.1:8787
CPU=1 EDIT=1 node tests/audio-bench.mjs http://127.0.0.1:8787
MIRROR=1 GPU=1 node tests/audio-bench.mjs http://127.0.0.1:8787
```

Use `EDIT=1` to time a one-sentence revision after each Text to Speech run. Compare the same browser, model and machine with other tests stopped. The playback clock starts at Play and stops when the new audio advances. The first run includes downloads. Check transfer bytes before comparing reloads. Run `npm run qa -- 'perf/'` to verify the exact WAV samples, generation count, idle artwork requests, tool switching and mask gestures.

## Serving model files

The eight newer panels use pinned upstream model revisions from Hugging Face. See [the image and document worker](src/tools/compact-worker.js) and [the sticker editor](src/tools/sticker.js). Run `npm run qa -- compact.spec everyday.spec` to exercise their sample flows. The R2 checks below cover the files listed in the mirror manifest.

The public R2 Standard bucket `tooldrawer-models` keeps original model files and separate gzip copies where compression saves at least 32 KiB. Only public model data and license files belong in this bucket. Keep user data on device.

- `node scripts/models.mjs --verify` checks all object sizes, CORS and cache headers. The release preflight runs this check.
- `npm run models` downloads the preferred representations (about 446 MB for 544 MB decoded) and checks SHA-256 for each file and each 4 MiB block against `src/tools/model-files.json`.
- To update a model, verify its source revision and redistribution rights, then upload the licensed files under new content-addressed keys before changing the manifest. Keep old objects available for existing tabs. Use `v1/<lowercase SHA-256 hex>.bin` for model files and `v1/<hash>/eng.traineddata.gz` for English OCR. Use multipart upload above the Wrangler CLI limit. Set `Cache-Control: public, max-age=31536000, immutable` and allow anonymous cross-origin GET and HEAD requests. The production domain uses HTTPS. Keep the development r2.dev URL disabled.

The app downloads only the selected model and voice. Inference workers retain existing browser cache keys and verify the response as it streams. For files with a `gzip` byte count in the manifest, publish the verified gzip representation at `v1/<original-sha256>.bin.gz` with `Content-Encoding: gzip` and add `no-transform` to the immutable cache policy. Keep the decoded hashes and sizes unchanged. If a compressed request cannot start, workers try the original object before the pinned source. Failed streamed integrity checks stop the download. Run `npm run models` to verify the decoded files before release. A restricted chat frame without workers can use the original provider directly. Returning desktop users can start loading cached weights on tool activation. Background loading skips missing weights, mobile devices and Data Saver. Browsers can evict cached files. Private windows may download them again.

- [Whisper Tiny](https://huggingface.co/Xenova/whisper-tiny.en/tree/79fb389fc764e7c395bd330e9531d9d32ada7049), [OR-MBG](https://huggingface.co/onnx-community/ormbg-ONNX/tree/034e2d884afbab897e10e78fc5bb566b29533fd6) and [English OCR data](https://www.npmjs.com/package/@tesseract.js-data/eng/v/1.0.0)
- [Kokoro source](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231) and [Apache 2.0 license](public/licenses/kokoro.txt)
- [Moonshine Tiny source](https://huggingface.co/onnx-community/moonshine-tiny-ONNX/tree/a6da1241cd305dcd64eab1edbd615f2bb9aabb95) and [MIT license](public/licenses/moonshine.txt)
- [MI-GAN source](https://huggingface.co/andraniksargsyan/migan/tree/406830d0fa60666da0071c342ad2fbc8f30c5c64) for Erase, [TrOCR Small source](https://huggingface.co/Xenova/trocr-small-handwritten/tree/02bea33ca09a70e2e2d91140a7e6e1a729606a5b) for Handwriting, [OPUS-MT Spanish to English source](https://huggingface.co/Xenova/opus-mt-es-en/tree/eadfd7c658a9d8929ac3b8e996b68a68e2c7d480) for Translate Subtitles, [pyannote segmentation source](https://huggingface.co/onnx-community/pyannote-segmentation-3.0/tree/733a93b6473d019a773298e08cefa686894b1854) for Who Said What, and their [notices](public/licenses/compact.txt)
- [RNNoise WASM 2025.1.5](https://www.npmjs.com/package/@shiguredo/rnnoise-wasm/v/2025.1.5) for Audio Enhancer: `dist/rnnoise.js`, mirrored unchanged with jsDelivr as its fallback, and its [notices](public/licenses/compact.txt)

## Development

Start with [how we build](AGENTS.md#how-we-build). The [ToolDrawer design philosophy](docs/app-design.md) explains how we decide what belongs in a tool.

```bash
git switch dev
npm ci
npm run dev
```

### Repo map

Read the [product priorities](docs/local-outcomes.md) and [earlier MCP App and WebGPU findings](docs/VISION-AND-FINDINGS.md).

| Path | Ships? | What it holds |
| --- | --- | --- |
| `src/` | Yes | Worker, site pages, tool panels and in-browser model runners |
| `public/` | Yes | Static assets served with the site: fonts, icons, examples, licenses |
| `packages/tooldrawer/` | Yes, to npm | The `tooldrawer` CLI and local stdio MCP server |
| `plugin/`, `server.json` | Yes, as listings | Plugin manifest and MCP Registry manifest |
| `art/` | No | Icon sources. `node scripts/render-tool-icons.mjs` renders the WebPs that ship |
| `scripts/` | No | Build, release, model, benchmark, QA and analytics tooling. `render-brand.mjs` regenerates the favicons and share card from `src/brand.js` |
| `tests/` | No | Offline tests (`npm test`) and Playwright browser QA (`npm run qa`) |
| `prototypes/components/` | No | Component gallery for `npm run components` |
| `docs/` | No | Design, process and runtime guides |

Run the smoke test suite against local dev or a live deployment:

```bash
node tests/mcp-smoke.mjs http://127.0.0.1:8787
node tests/mcp-smoke.mjs https://tooldrawer.app
```

## Release workflow

Work on `dev` with Node and the Bun version in `.bun-version` installed. Run `npm ci` once: it installs the pinned Wrangler that the preview, check and release scripts use. Push as often as useful. GitHub Actions runs `npm run check` on pushes and pull requests to `dev` and `main`. Nothing deploys on push. Keep Cloudflare Git builds disconnected unless intentionally changing the release flow.

1. Run `npm run check` to run the offline tests, build the UI, dry-run the Worker bundle and smoke-test a temporary local Worker.
2. Commit and push the reviewed work to `origin/dev`. Run `npm run release` for a preflight. The legacy `npm run deploy` command also defaults to a check. Neither command publishes without a commit argument.
3. After Justin approves going live, run the printed `npm run release -- --publish <full-commit-sha>` command. It verifies a clean dev branch that matches `origin/dev` and already contains remote main, repeats the model and `npm run check` checks, fast-forwards remote main, deploys once, verifies the SHA on `/health` and runs the production smoke suite. A successful release gets a `live-YYYYMMDD-<short-sha>` tag. The checkout stays on dev. The tag does not cover signed-in hosts. Review `npm run verify:connectors -- --status` before claiming the Claude, ChatGPT and Grok Bot apps work.
4. Verify the changed user flow on the live site. For audio changes, try playback and a real transcription.

The release script is a local safeguard. Direct Git and Cloudflare access still work. Keep the checkout idle while publishing. Remote main is the release candidate until verification finishes. If a release stops, compare the live health response, Cloudflare deployment history, remote main and latest live tag before retrying. For a broken production version, use Cloudflare's rollback to the last verified Worker version, verify the site, then revert or fix the change on dev. Never rewrite main history.

## License

MIT
