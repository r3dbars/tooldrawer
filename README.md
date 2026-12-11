# ToolDrawer

**Free, private local AI tools inside Claude, ChatGPT, and your browser.**

ToolDrawer (`tooldrawer.app`) is an open-source, zero-upload utility drawer of small open-weight AI models that run 100% on your own device via WebAssembly and WebGPU.

No installs. No API keys. No sign-up. Nothing gets uploaded to a server.

## Why ToolDrawer?

Cloud AI chats like Claude and ChatGPT excel at reasoning, but they do not run open-weight models directly on your hardware. ToolDrawer plugs into chat via MCP Apps (and works standalone on the web) so you can pull out fast, free, private local AI tools whenever you need them: natural local voices, private audio transcription, and more small open-weight models over time.

Read the product thesis and verified MCP App / WebGPU findings in [`docs/VISION-AND-FINDINGS.md`](docs/VISION-AND-FINDINGS.md).

## Supported Tools

Both MCP tools are declared read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`) and process all user data strictly on-device.

- **Kokoro Voice (`read_aloud`):** Natural voice reader powered by `Kokoro-82M` (~92 MB on CPU or 326 MB on WebGPU, cached once in your browser). Includes 8 voices (`af_heart`, `af_bella`, `af_nova`, `af_sky`, `am_michael`, `am_adam`, `bf_emma`, `bm_george`), word-by-word follow-along, real PCM waveform scrubbing, speed controls, in-memory take caching, and WAV export.
- **Audio Transcriber (`transcribe_audio`):** Private audio transcription powered by `Moonshine-Tiny` (~50 MB, cached once in your browser). Record directly from your microphone or drop MP3, M4A, WAV, OGG, WebM, and MP4 files with chunked timestamps, one-click handoff to Kokoro Voice, and silent context handoff back to chat (`updateModelContext`).

## Connect ToolDrawer

### Hosted MCP Connector URL

Add this URL as a custom remote MCP connector (no auth or API key required):

```
https://tooldrawer.app/mcp
```

- **Claude (Desktop, Web, Mobile):** Settings -> Connectors -> Add custom connector -> paste `https://tooldrawer.app/mcp`.
- **ChatGPT:** Settings -> Apps & Connectors -> Add custom MCP connector -> paste `https://tooldrawer.app/mcp`.
- **Cursor / VS Code / LM Studio:** Add a remote HTTP MCP server entry pointing to `https://tooldrawer.app/mcp`.
- **CLIs (Claude Code, Codex):** Run `claude mcp add --transport http tooldrawer https://tooldrawer.app/mcp`. In clients that do not render interactive MCP Apps inline, each tool returns a direct clickable `webUrl` (`https://tooldrawer.app/voice` or `https://tooldrawer.app/transcribe`).

### Standalone Web App & Pages

- App home: `https://tooldrawer.app/`
- Kokoro Voice: `https://tooldrawer.app/voice`
- Audio Transcriber: `https://tooldrawer.app/transcribe`
- Documentation: `https://tooldrawer.app/docs`
- Privacy Policy: `https://tooldrawer.app/privacy`
- Terms of Use: `https://tooldrawer.app/terms`
- Agent summary: `https://tooldrawer.app/llms.txt`

## Privacy Policy

The full live privacy policy is available at `https://tooldrawer.app/privacy`.

- **Zero data collection:** ToolDrawer does not collect, store, log, sell, or share your text, audio files, microphone recordings, or transcripts.
- **100% on-device execution:** `Kokoro-82M` and `Moonshine-Tiny` run locally inside your browser or your AI client's sandboxed iframe. User text and audio never leave your device for ToolDrawer's servers.
- **Zero accounts or tracking:** No login, no API keys, no analytics trackers, and no third-party advertising cookies.
- **One-time static model downloads:** On first use, your browser fetches open-weight model files directly from Hugging Face (`huggingface.co`, `*.hf.co`, `*.xethub.hf.co`) and JavaScript runtime modules from jsDelivr (`cdn.jsdelivr.net`), then caches them locally in browser storage so future sessions load in seconds.
- **Local-only microphone usage:** Microphone permission is requested only when you click Record inside Audio Transcriber. Audio stays strictly in local memory and is never uploaded.
- **Contact:** Reach out at `hello@tooldrawer.app` or open an issue at [github.com/r3dbars/tooldrawer/issues](https://github.com/r3dbars/tooldrawer/issues).

## Audio performance

Voice uses full-precision WebGPU on capable desktops. Choose CPU in the voice menu to use the smaller model. On supported desktops, Voice respects a saved choice, then favors cached weights. With neither, a bandwidth estimate below 5 Mbps selects CPU for a smaller first download. You can switch to WebGPU at any time on those devices. Phones, low-memory devices, Data Saver, slower connection types and browsers without hardware WebGPU use the smaller model automatically. Both half-precision variants produced invalid output in testing on Apple Metal. Moonshine uses quantized WebAssembly because it was faster in the sample transcription test.

The standalone pages enable cross-origin isolation for threaded WebAssembly. Chat clients control their own isolation and worker policies. If a host blocks workers, inference can run on the page thread and may affect responsiveness. Downloads stop after 60 seconds without progress. Each inference step has a 90-second limit. Cancellation terminates the worker, and a failed GPU computation can retry once on the CPU. A chat host running inference on the page thread cannot interrupt a synchronous calculation.

Run `npm test` for the offline engine checks. For the optional browser benchmark, use an installed copy of Chrome and install Playwright locally with `npm install --no-save --package-lock=false playwright`. Start the site, then run the following in another terminal. The benchmark downloads real models into a fresh browser context and measures the default Voice text and 11-second Transcribe sample, followed by two reloads each. A longest task of zero means Chrome saw no main-thread task of 50 ms or longer during that interval.

```bash
node tests/audio-bench.mjs http://127.0.0.1:8787
CPU=1 node tests/audio-bench.mjs http://127.0.0.1:8787
```

## Development

```bash
git switch dev
npm ci
npm run dev
```

Run the smoke test suite against local dev or a live deployment:

```bash
node tests/mcp-smoke.mjs http://127.0.0.1:8787
node tests/mcp-smoke.mjs https://tooldrawer.app
```

## Release workflow

Work on `dev` with Node, Bun, and Wrangler installed. Push as often as useful. The local preview uses Wrangler. This repository has no hosted build on push. Keep Cloudflare Git builds disconnected unless intentionally changing the release flow.

1. Run `npm run check` to run the offline tests, build the UI, dry-run the Worker bundle and smoke-test a temporary local Worker.
2. Commit and push the reviewed work to `origin/dev`. Run `npm run release` for a preflight. The legacy `npm run deploy` command also defaults to a check. Neither command publishes without a commit argument.
3. After Justin approves going live, run the printed `npm run release -- --publish <full-commit-sha>` command. It verifies a clean, synced dev branch, repeats the checks, fast-forwards remote main, deploys once, verifies the SHA on `/health` and runs the production smoke suite. A successful release gets a `live-YYYYMMDD-<short-sha>` tag. The checkout stays on dev.
4. Verify the changed user flow on the live site. For audio changes, try playback and a real transcription.

The release script is a local safeguard. Direct Git and Cloudflare access still work. Keep the checkout idle while publishing. Remote main is the release candidate until verification finishes. If a release stops, compare the live health response, Cloudflare deployment history, remote main and latest live tag before retrying. For a broken production version, use Cloudflare's rollback to the last verified Worker version, verify the site, then revert or fix the change on dev. Never rewrite main history.

## License

MIT
