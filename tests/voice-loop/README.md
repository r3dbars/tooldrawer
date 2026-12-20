# Read Aloud checks

Run `npm test` for the offline tests. Use `node --test tests/voice-loop/playback-block-attribution.test.mjs` to repeat one case. Keep fixtures synthetic. Run a real implementation against fakes at network, clock and audio boundaries. Confirm at least one valid case before testing failure.

Each file is named for the behaviour it checks. Shared prefixes group them:

* Outcomes and attempts: `primary-*`, `listening-proxy-seeks`, `streamed-start-order`, `retry-*`, `controls-one-attempt`, `vote-redelivery`, `playback-block-attribution`, `unfinished-run-timing`, `shared-tool-panels`.
* Latency and builds: `latency-*`, `performance-connector-timings`, `build-coverage`, `panel-app-build`.
* Release evidence and receipts: `gate-*`, `suite-required-titles`, `recipe-single-release`, `host-export-receipts`.
* Vendor delivery and privacy: `probe-*`, `delivery-mode-receipts`, `sentry-id-spelling`, `report-privacy-sweep`, `playback-payload-canaries`, `collector-stream-cap`, `chatgpt-panel-cors`, `read-aloud-rejections`.
* Audio, text and discovery: `wav-*`, `chunking-*`, `paused-clock-callbacks`, `notes-speech-search`, `search-then-read-aloud`.

`report-privacy-sweep` rotates its private-text cases so it stays under 15 seconds. Set `REPORT_LEAK_SWEEP=full` to run every key, shape, window and event combination (about 8,000 reports, over a minute).

For real browser and signed-in checks, follow [Voice verification](../../docs/voice-verification.md). Local test success says nothing about the version inside a retained ChatGPT conversation.
