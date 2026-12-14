# Read Aloud checks

Run `npm test` for the offline tests. Use `node --test tests/voice-loop/21.test.mjs` to repeat one case. Keep fixtures synthetic. Run a real implementation against fakes at network, clock and audio boundaries. Confirm at least one valid case before testing failure.

Cases 01–10 cover outcomes, privacy and vendor delivery. Cases 11–20 cover latency and release evidence. Cases 21–30 cover playback and event ingestion. Cases 31–40 cover audio, discovery and retries. Case 48 checks the actual panel version. Other assignments fixed the implementation or reviewed the evidence.

For real browser and signed-in checks, follow [Voice verification](../../docs/voice-verification.md). Local test success says nothing about the version inside a retained ChatGPT conversation.
