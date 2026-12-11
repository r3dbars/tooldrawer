# Pocket GPU

**Local AI for the masses.** A free, open-source, zero-upload toolbox of small open-weight AI utilities that runs 100% on your own device inside **Claude**, **ChatGPT**, **iOS**, and any modern browser.

No installs. No API keys. No sign-up. Nothing gets uploaded to a server.

## Why Pocket GPU?

Cloud AI chats like Claude and ChatGPT are great at reasoning, but they do not run open-weight local models on your hardware. Pocket GPU acts like a utility drawer you can pull out inside chat (or directly on the web) to run fast, free, private local AI tasks: natural local voices, private audio transcription, and more small open-weight models over time.

Read the full product thesis and live-verified MCP App / WebGPU findings in [`docs/VISION-AND-FINDINGS.md`](docs/VISION-AND-FINDINGS.md).

## V1 Tools

- **Kokoro Voice (`read_aloud`):** Tactile voice studio powered by `Kokoro-82M` (~92 MB, cached once on-device). 8 voices (`Heart`, `Bella`, `Nova`, `Sky`, `Michael`, `Adam`, `Emma`, `George`), word-by-word follow-along reader, real PCM waveform scrubber, speed controls, in-memory take caching, WAV export, and silent context handoff.
- **Audio Transcriber (`transcribe_audio`):** Private audio transcription powered by `Moonshine-Tiny` (~50 MB, cached once on-device). Record straight from your mic or drop MP3, M4A, WAV, OGG, WebM, and MP4 files with chunked timestamps, one-click handoff to Kokoro Voice, and silent context handoff back to Claude/ChatGPT (`updateModelContext`).

## Connect to Claude or ChatGPT

Add the hosted MCP URL as a custom connector (no auth required):

```
https://pocketgpu.example.com/mcp
```

Or open the standalone web app directly:

```
https://pocketgpu.example.com/
```

## Development

```bash
npm install
npm run build:ui
npm run deploy
npm run test:live
```
