# ToolDrawer inside Claude, ChatGPT and Grok Bot

The first successful run ends when someone has a useful local result. Opening a panel, transmitting a file and adding model context are three separate events. A browser link is an alternate path. Only an explicit Send action should add the reviewed result to model context. When a run ends, the panel may add a content-free [run outcome](mcp-tools.md#run-outcomes) so the agent knows whether it worked.

## Start here

To add a tool to MCP or change the panel, follow [adding a tool to MCP](mcp-tools.md). Its host table lists what each client receives and its known quirks.

For the Claude directory build and the ChatGPT review cases, use [directory acceptance](directory-acceptance.md): `npm run test:directory`, `npm run qa:directory`, the coverage matrix and the signed-in checklist.


Run `npm run qa:connectors` for the three simulated chat hosts. This uses Chrome, synthetic inputs and local inference. Some speech tests fetch public model weights. The routing sweep opens every live tool at phone and desktop widths, varies the order, resizes the card, and mixes input-first, result-only and duplicate notifications. It checks the selected panel, overflow and unintended transfers. Opening a tool does not establish the quality of its output.

Use `QA_SEED=826 npm run qa:connectors` to reproduce a run. For a faster routing-only pass use `QA_SEED=826 npm run qa -- --grep @connector-fuzz`. The default seed is 825. The Playwright report includes the route and failing step. Change the seed to explore another ordering. Keep the same seed across all hosts for comparison.

## Signed-in checks

What each host lets us see (client name, panel, outcome model context, call-ID join) on web, desktop and phone is in the [host visibility matrix](host-visibility.md). Fill a cell after a signed-in check with `npm run host:visibility -- --packet` and the refresh command it prints.

Run `npm run verify:connectors -- --status` to see the latest manual result for each client and surface at the checkout commit. Run one check at a time from the live commit, for example `npm run verify:connectors -- grokbot mac`. Choose `claude`, `chatgpt` or `grokbot` and `web`, `mac`, `windows` or `iphone`. Web means a desktop browser. Use the actual installed app for each other target and a physical phone for iPhone. Mark unavailable apps as unavailable. These are test targets, not support claims.

Use an authorized account with synthetic content. Check natural discovery before naming ToolDrawer. Test inline library, audible speech, exported WAV, copied sample transcript, privacy and a fresh chat. Record a browser handoff separately. The command checks the release before and after, saves one private manual report in `dist/connector-acceptance/`, and exits unsuccessfully for incomplete checks. These are tester observations. They cannot establish the identity of a remote client or prove which cached panel ran. Keep the deeper checks below for debugging.

The command names the address to connect, `https://tooldrawer.app/mcp?td_probe=audit`. Its mark keeps your calls out of the usage numbers, so never test on the plain address. Before sending synthetic prompts, confirm that the MCP request, panel reports and any browser handoff will be isolated from usage analytics. A website audit link does not mark a separate chat session. If the client cannot isolate these requests, record the blocker and stop before prompting. Never change an account to bypass this check.

A manual pass covers the tool library, Text to Speech and Speech to Text. The command lists the tools it did not try. The pass needs a client version, inline panels and a host save. Supply only the local path to the reopened synthetic WAV. The verifier inspects PCM format, level and clipping locally. It keeps the generated phrase, SHA-256, bytes and duration, discarding the path and pasted transcript. A browser save is a fallback. Missing file evidence leaves a run partial, including earlier reports that lacked this check. The person still checks that the saved speech matches the phrase and number.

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
| 12–16, 32–33, 36 | Reordered input, error and result notifications preserve the current work. A pending share stays locked. | `tests/host-input.test.mjs`, `field/restricted`, `embedded` |
| 03–06, 11, 19 | Compare list and read metadata, verify the HTML hash, reread a previous URI, check CSP parity and replay partial widget insets in arrival order. | `tests/mcp-smoke.mjs`, `field/widget`, `field/insets` |
| 17–18, 20–25 | Reach the primary control on every live tool at 320, 375, 390, 412, 466, 951 and 1280 px. Retain focus, selection and playback through folding. Check keyboard composition and the drawer at 79 px usable height. | `embedded`, `site`, `field/desktop`, `field/insets`, `stress/ime`, `design/iphone`, `design/motion`, `design/theme` |
| 27–30, 34–35 | Stop, time out or cancel a save and require fresh consent. Preserve editable text on refusal. Offer the tool URL for unsupported binary saves. Compare the edited TXT against explicit context. | `tests/host-chunks.test.mjs`, `field/restricted`, `stress/binary`, `embedded` |
| 37–41, 45–46 | Ignore stale chooser and microphone grants, release tracks, preserve keyboard paste, and recover from a blocked picker, storage failure or a failed first recording. Abandoned homepage drops expire on revisit. | `field/interruption`, `field/mic-retry`, `field/privacy`, `field/restricted`, `stress/teardown`, `tests/engine.test.mjs` |
| 42–44 | Switch Draft → Pitch → Story mid-generation. Only Story plays. Recover from autoplay denial without replacing the take. Compare saved bytes with playback. A blocked worker should offer recovery. | `site`, `voice`, `stress/burst`, `stress/no-worker` |
| 47–49 | Offer a new file choice after an unreadable recording. | `field/clean`, `field/retry`, `embedded` |

Browser test names in this table are relative to `tests/qa` and end in `.spec.mjs`.

## What still needs an actual client

- **Claude** — Install the connector from the prefilled link. Check the real sandbox and model origins against the [MCP Apps CSP and CORS guide](https://apps.extensions.modelcontextprotocol.io/api/documents/csp-and-cors.html). Run the sample, try microphone denial and save the result.
- **ChatGPT** — Select the plugin and invoke it in a fresh chat. Check the actual widget origin and link behavior against [OpenAI's UI guide](https://developers.openai.com/plugins/build/chatgpt-ui). Check that the connector avatar renders in both light and dark themes (if ChatGPT's `/backend-api/aip/connectors/.../logo?theme=light` returns `404`, refresh or recreate the custom connector and upload `plugin/assets/tooldrawer.png`; see [connector submission](connector-submission.md#connector-icon-in-chatgpt-web)). Test partial updates, refusal and explicit context sharing.
- **Both** — Record which capabilities are advertised. User-Agent detection is a hint. Unidentified and mixed clients get common metadata. Check that a [run outcome](mcp-tools.md#run-outcomes) reaches the model on the next turn without removing an earlier share. Check host caching across a version change, real keyboard and VoiceOver feedback, and memory pressure on a long recording. The host protocol still requires one complete encoded binary. Closing an already dispatched save cannot retract bytes the host received.
