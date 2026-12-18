# ToolDrawer: Product Thesis & Verified Technical Findings

Date: 2026-12-11
Status: Live at `https://tooldrawer.app` (MCP endpoint: `https://tooldrawer.app/mcp`)

## 1. The Thesis: Local AI to the Masses

Most people never install Ollama, Python, or local model runners. They live inside **Claude**, **ChatGPT**, **iOS**, and normal web browsers.

ToolDrawer puts a **free, zero-upload junk drawer of small open-weight AI tools** directly inside the AI chats and browsers people already use:

- **Zero installs, zero API keys, zero sign-up.**
- **Zero server GPU bill.** The Cloudflare Worker only serves lightweight HTML/JS and MCP metadata; the actual AI models download directly from Hugging Face into the user's browser cache and run 100% on the user's own device (WebGPU / WASM).
- **Zero uploads.** Audio, text, and files stay strictly on the user's device.
- **Extends Claude & ChatGPT with capabilities they lack or charge too much for:** natural local voices, private audio transcription, background removal, OCR, local batch labeling, and tiny on-device LLMs.
- **Two-door distribution:**
  1. **Standalone website (`https://tooldrawer.app`):** Anyone can try every local AI utility free in one click, with zero setup.
  2. **1-click MCP connector inside Claude & ChatGPT:** The exact same tools plug into chat so Claude/ChatGPT can hand live context straight into a local model and pull results back without copy-paste.

## 2. Live-Verified Platform Facts (Dec 11, 2026)

Every constraint below was tested live on macOS + iOS across Claude Desktop (`Claude 1.0.0`), ChatGPT (`chatgpt 26.1204.51411`), and iOS Safari/app:

| Capability | Result | Implementation Rule |
|---|---|---|
| **WebGPU in Claude MCP App iframe** | Passed (`apple / metal-3` compute shader, `Qwen3-0.6B-ONNX` at `58.6–69.2 tok/s`) | Works with zero local daemon and zero cloud API |
| **WebGPU in ChatGPT MCP App iframe** | Passed (`Qwen3-0.6B-ONNX` at `71.3 tok/s`) | Same hosted Worker URL works in both hosts |
| **Cross-chat model caching (Claude)** | Passed (`1.6s` warm load vs `55s` cold; `15.8 GB` storage quota) | Set `_meta.ui.domain` to `sha256(exactMcpUrl).slice(0, 32) + ".claudemcpcontent.com"` |
| **Cross-chat model caching (ChatGPT)** | Passed (`1.3s` warm load) | Omit `.claudemcpcontent.com` when User-Agent is OpenAI; ChatGPT pins `mcp-endpoint-<hash>.web-sandbox.oaiusercontent.com` automatically |
| **SharedArrayBuffer in sandbox iframe** | `false` (`crossOriginIsolated=false`) | Always set `env.backends.onnx.wasm.numThreads = 1` |
| **Direct localhost fetch** | Blocked by CSP | Never rely on localhost; fetch weights from Hugging Face (`huggingface.co`, `*.hf.co`, `*.xethub.hf.co`) and JS from `cdn.jsdelivr.net` via `_meta.ui.csp` |
| **MCP App HTML caching (Claude)** | Claude caches `resources/read` HTML per `ui://` URI | Content-hash the UI URI on build (`ui://tooldrawer/app-<hash>.html`) and keep legacy fallback + `cache-control: no-store` |
| **Silent context handoff to chat** | `app.updateModelContext()` succeeds silently with zero warning | Never use `app.sendMessage()` (triggers Claude's red malicious-content warning) |
| **iOS support** | Verified live on iOS for both Kokoro Voice and Moonshine Transcriber | Keep WASM `numThreads = 1` and responsive mobile layout (`360px`+) |

## 3. V1 Shipped Tools

1. **Kokoro Voice (`read_aloud`)**
   - Model: `onnx-community/Kokoro-82M-v1.0-ONNX` (`q8`, `wasm`, ~92 MB) via `kokoro-js@1.2.1`
   - Verified voices: `af_heart`, `af_bella`, `af_nova`, `af_sky`, `am_michael`, `am_adam`, `bf_emma`, `bm_george`
   - Features: instant play/pause, interactive waveform scrubber, clickable sentence follow-along, speed controls, WAV export
2. **Audio File Transcriber (`transcribe_audio`)**
   - Model: `onnx-community/moonshine-tiny-ONNX` (`q8`, `wasm`, ~50 MB) via `@huggingface/transformers@4.3.2`
   - Features: local decode of MP3, M4A, WAV, OGG, WebM, MP4 into 16 kHz mono, 25s chunked timestamps, copy, and silent `updateModelContext()` handoff back to Claude/ChatGPT

## 4. Next Tool Ideas (Pluggable Registry)

Add new small local models via `src/tools/registry.js` without changing the Worker shell:

- **Background Remover** (`RMBG-1.4` / `MODNet`) — instant transparent PNGs inside chat or web
- **Screenshot / PDF OCR** — pull clean text from images locally with zero uploads
- **Private PII Scrubber / Local Batch Tagger** (`Qwen3-0.6B` / small instruct model on WebGPU) — scrub sensitive data or tag 100 rows locally before handing anything to cloud chat
- **Semantic Search / Local Embeddings** (`embeddinggemma` / `all-MiniLM`) — cluster or rank pasted notes locally
- **Audio Cleaner / Voice Isolation** — clean up noisy recordings before sharing

## 5. Distribution & Onboarding Playbook (Active Focus)

Key levers to explore and execute next:
- **Website-first utility funnel:** Clean, ultra-fast standalone tool pages (the zero-friction feel of a single-purpose utility site, powered by real on-device open-weight AI models) with a persistent "Add to Claude / Add to ChatGPT" 1-click banner.
- **Official connector directories:** Submit to Anthropic's Claude Connectors directory and OpenAI's ChatGPT Apps/Connectors ecosystem so users can toggle ToolDrawer on in 1 click without pasting a URL.
- **Custom domain (Done):** Locked permanently to `https://tooldrawer.app` (`https://tooldrawer.app/mcp`) before directory submission so the `_meta.ui.domain` cache hash stays stable forever.
