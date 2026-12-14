# ToolDrawer on physical phones

Use synthetic inputs only. Mark each check **Pass / Fail / Blocked / Not run** per phone, build and client.

## Connect

- [ ] **Android Chrome, local.** Run `npm run dev` on the computer. Enable USB debugging, connect by data cable, unlock and authorize. In desktop Chrome open `chrome://inspect/#devices` → **Discover USB devices** → **Port forwarding**. Map phone port `8787` to `127.0.0.1:8787` (use Wrangler’s port on the right). Enable forwarding → **Done**. Open `http://localhost:8787/voice` on the phone. Check `/health` reports `local`. Remove forwarding and restore debugging settings afterward. [Chrome guide](https://developer.chrome.com/docs/devtools/remote-debugging/local-server)
- [ ] **Android Chrome and iPhone Safari, hosted.** Match [health](https://tooldrawer.app/health) → `release` to the intended SHA. Open [Text to Speech](https://tooldrawer.app/voice) on each phone. For diagnostics use [Safari Web Inspector](https://webkit.org/web-inspector/enabling-web-inspector/).

## Repeat per browser and build

- [ ] **Text to Speech.** Play Draft check, switch mid-generation to Pitch and play again. Hear only Pitch. Pause, resume, save and replay the WAV in Files. Time tap to audible speech before and after reload.
- [ ] **Layout.** Edit with keyboard open, rotate, background and return. Verify draft, playback, save and tool switcher remain accessible.
- [ ] **Transcribe.** Deny microphone access. Run the sample and compare opening words. Allow recording, capture synthetic speech, stop and verify microphone release.
- [ ] **Redact.** Mask the sample name manually. Reopen the PNG and verify the name stays hidden.

## Hosted MCP in real chats

- [ ] Enable `https://tooldrawer.app/mcp` without authentication in authorized, signed-in [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) and [ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt) accounts. Test each phone client separately. Mark unavailable connectors **Blocked** and explain why.
- [ ] Ask ToolDrawer to read “The red kite flew home.” Verify `read_aloud`, matching inline text, audible playback and saved audio.
- [ ] In a fresh chat request `find_tool` for “transcribe”, then `open_tool` with `tool_id=transcribe`. Run the sample inline. Where available, tap **Send to chat** and verify the assistant quotes the opening words.
- [ ] Record actual calls and inline outcomes. Score any `webUrl` fallback separately. Simulations cannot establish a host pass. [More cases](connector-submission.md#manual-acceptance)

## Keep minimal proof

- [ ] Log UTC, phone model, OS, client version, local SHA and edits or hosted release, route/tool, sample, timings, expected vs. observed result and first failing step. Keep sanitized crops and sample exports locally outside Git. Exclude account details, notifications, chat history, tokens, raw traces and mic recordings.
