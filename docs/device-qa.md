# ToolDrawer on physical phones

Use synthetic inputs only. Mark each check **Pass / Fail / Blocked / Not run** per phone, build and client.

## Connect

- [ ] **Android Chrome, local.** Run `npm run dev` on the computer. Enable USB debugging, connect by data cable, unlock and authorize. In desktop Chrome open `chrome://inspect/#devices` → **Discover USB devices** → **Port forwarding**. Map phone port `8787` to `127.0.0.1:8787` (use Wrangler’s port on the right). Enable forwarding → **Done**. Open `http://localhost:8787/voice` on the phone. Check `/health` reports `local`. Remove forwarding and restore debugging settings afterward. [Chrome guide](https://developer.chrome.com/docs/devtools/remote-debugging/local-server)
- [ ] **Android Chrome and iPhone Safari, hosted.** Match [health](https://tooldrawer.app/health) → `release` to the intended SHA. Open [Text to Speech](https://tooldrawer.app/voice) on each phone. For diagnostics use [Safari Web Inspector](https://webkit.org/web-inspector/enabling-web-inspector/).

## Grok Bot article playback on a physical iPhone

Use a synthetic article of at least 1,200 words with distinct opening, middle and closing lines. Record the app build, iOS version, release, voice, cold or warm start and time to first audible word. Keep the phone and account details private.

- [ ] Put the article in chat, turn on voice mode and ask “Can you read this whole article back to me?” Record whether Grok invokes ToolDrawer, which tool it chooses and whether the last line reaches the player. A summary or a URL alone fails the reading task.
- [ ] Start once and leave the screen alone. Verify the first, middle and last lines in order without another tap. Note any talking over the narration by the host. Record a required initial tap separately from hands-free startup.
- [ ] Repeat at 1.5× with a fresh card. Check the speed after sentence transitions and again when the complete WAV replaces the stream. Log the wait before the first word separately from any pauses afterward. Compare the same device, network, voice and script at 1× and 1.5×. Mark cache state unknown if you cannot verify it.
- [ ] Save the WAV. Dismiss the first prompt and approve the second one. Reopen the file from Files and check the final line. A host acknowledgment alone does not verify the saved file.
- [ ] Repeat in ordinary chat, then with the screen locked after playback begins. Record each separately. If interrupted, check that the text remains and note where playback resumes.
- [ ] On a restricted iPhone card, use **Open article in browser**. Confirm both ends of the article survive, the address bar clears the fragment and playback starts on Play. Check the switch from streamed speech to the finished WAV for a restart or skipped words. Repeat with playback paused during generation. Record a browser result separately from inline playback.
- [ ] Check the local listening option where available. Interrupt it and try **Continue listening**. Verify it resumes at the interrupted sentence. Edit the text, check that the prefilled link disappears, then use Copy text and compare the last line. No chat message or browser navigation should happen on its own.
- [ ] Repeat with a public article link to test whether the host can retrieve its text. Record retrieval, tool selection, text transfer and playback separately.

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
