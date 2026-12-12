# ToolDrawer inside Claude and ChatGPT

The first successful run ends when someone has a useful local result. Opening a panel, transmitting a file and adding model context are three separate events. A browser link is an alternate path. Only an explicit Send action should add the reviewed result to model context.

## How to verify a build

Run `npm run check` for discovery, transport, worker metadata and the SDK client. Run the following local Chrome suites using an unused port. Set `QA_MODEL_CACHE=1` if the verified public models are already cached. The [browser guide](browser-qa.md) explains the fixtures and reports.

```sh
QA_PORT=8977 npm run qa -- --grep '@connect|@first-result|@mcp|@widget'
QA_PORT=8977 npm run qa -- --grep 'switch samples|15 rapid taps|@mic|@privacy|@keyboard'
```

The local host fixtures load the actual resource returned by the Worker. They simulate host messages, permissions and replies. They use synthetic inputs and public samples. Chrome runs muted. A decoded WAV and advancing player time establish playback in this fixture. Use the [device checklist](device-qa.md) for audible playback and real-client signoff.

## Acceptance matrix

The numbers map to the 50 review areas. Each row names a reproducible check. Run the first three rows before investigating presentation details.

| Areas | Acceptance criterion | Evidence to inspect |
| --- | --- | --- |
| 09, 26, 31, 50 | File, URL and attachment arguments fail without echoing the value. No file transfer before confirmation, including held Enter. Pressing Copy during a late handshake never sends. | `tests/mcp-smoke.mjs`, `tests/host-chunks.test.mjs`, `field/late`, `field/restricted` |
| 01–02, 07–08, 10 | Complete setup, retry a blocked clipboard, discover a tool, open it directly or through the router, and copy the 11-second transcript. Clean links explain when to paste again. | `field/onboarding`, `embedded` first-result cases, `tests/mcp-client.mjs`, `tests/catalog.test.mjs` |
| 12–16, 32–33, 36 | Reordered input, error and result notifications preserve the current work. A pending share stays locked. Reviewed masks survive edits. Extract asks before replacing a different Redact review. | `tests/host-input.test.mjs`, `stress/ambiguous`, `field/restricted`, `field/redact`, `field/extract`, `embedded` |
| 03–06, 11, 19 | Compare list and read metadata, verify the HTML hash, reread a previous URI, check CSP parity and replay partial widget insets in arrival order. | `tests/mcp-smoke.mjs`, `field/widget`, `field/insets` |
| 17–18, 20–25 | Reach the primary control on each of 38 tools at 320, 375, 390, 412, 466, 951 and 1280 px. Retain focus, selection and playback through folding. Check keyboard composition and the drawer at 79 px usable height. | `embedded`, `site`, `field/desktop`, `field/insets`, `stress/ime`, `design/iphone`, `design/motion`, `design/theme` |
| 27–30, 34–35 | Stop, time out or cancel a save and require fresh consent. Preserve editable text on refusal. Offer the tool URL for unsupported binary saves. Compare edited CSV and SRT against explicit context. | `tests/host-chunks.test.mjs`, `field/restricted`, `stress/binary`, `embedded` |
| 37–41, 45–46 | Ignore stale chooser and microphone grants, release tracks, preserve keyboard paste, and recover from a blocked picker, storage failure or a failed first recording. Abandoned homepage drops expire on revisit. | `field/interruption`, `field/mic-retry`, `field/privacy`, `field/restricted`, `stress/teardown`, `tests/engine.test.mjs` |
| 42–44 | Switch Draft → Pitch → Story mid-generation. Only Story plays. Recover from autoplay denial without replacing the take. Compare saved bytes with playback. A blocked worker should offer recovery. | `site`, `voice`, `stress/burst`, `stress/no-worker` |
| 47–49 | Release partial chapter players, export exactly the edited PCM range after a cancelled clip, and offer a new file choice after an unreadable recording. | `field/audiobook`, `field/clip`, `field/clean`, `field/retry`, `embedded` |

Browser test names in this table are relative to `tests/qa` and end in `.spec.mjs`.

## What still needs an actual client

- **Claude** — Install the connector from the prefilled link. Check the real sandbox and model origins against the [MCP Apps CSP and CORS guide](https://apps.extensions.modelcontextprotocol.io/api/documents/csp-and-cors.html). Run the sample, try microphone denial and save the result.
- **ChatGPT** — Select the plugin and invoke it in a fresh chat. Check the actual widget origin and link behavior against [OpenAI's UI guide](https://developers.openai.com/plugins/build/chatgpt-ui). Test partial updates, refusal and explicit context sharing.
- **Both** — Record which capabilities are advertised. User-Agent detection is a hint. Unidentified and mixed clients get common metadata. Check host caching across a version change, real keyboard and VoiceOver feedback, and memory pressure on a long recording. The host protocol still requires one complete encoded binary. Closing an already dispatched save cannot retract bytes the host received.
