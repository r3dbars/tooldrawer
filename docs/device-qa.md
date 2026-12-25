# ToolDrawer on physical phones

Use synthetic inputs only. Mark each check **Pass / Fail / Blocked / Not run** per phone, build and client.

For how each device picks GPU, CPU or plain JavaScript, see [running models on this device](local-runtime-plan.md). For simulated hosts and desktop browsers, see [browser QA](browser-qa.md).

## Pick the right device

| Question | Where it can be answered |
| --- | --- |
| Does the flow work, look right and export? | Desktop browser QA, then a simulator or emulator. |
| Which backend ran, and how fast? | A physical phone. Simulators and headless browsers do not show real GPU, memory or thermal limits. |
| Does a chat host allow the panel, frame, worker or WASM? | The real signed-in client on a physical phone. Simulated hosts only model observed rules. |
| Does audio keep playing when locked or in voice chat? | A physical phone, by ear. |

Cover at least these runtime paths when a change touches models (from `src/tools/engine.js`, `src/tools/voice.js`, `src/ui/grok-voice.js`):

- **iPhone Safari, website.** Voice uses CPU Q8. Check that it plays; a page that reloads on its own while loading the voice is a memory crash.
- **iPad, Android Chrome, iPadOS desktop mode.** Voice always uses CPU Q8, like iPhone.
- **iPhone in a restricted chat panel.** Voice runs in the `tooldrawer.app/voice-engine.html` frame on CPU.
- **Claude on iPhone or iPad.** Uses the compact Kokoro files like every other host. Check `compact` in its reports: `used` means the small file worked; anything else means it fell back to the original.
- **Grok Bot on iPhone.** Pure-JavaScript Kokoro and Moonshine in the card, no worker, no WASM.
- **Data saver or a slow connection.** Nothing downloads until Play. CPU only.

Restricted frames and the Grok script load from production `tooldrawer.app`. A local change to them is not on the phone until it is released. Use the browser QA routes to test them locally first.

## Check which backend ran

- On the website, open Device & privacy → **Copy diagnostics**. It reports the view, whether WebAssembly compiles, Cache API, Send to chat and the last blocked tool (`src/tools/capabilities.js`). It never includes file contents.
- With Safari Web Inspector or Chrome remote debugging, read `data-backend` on the Text to Speech panel: `WebGPU`, `WASM` or `JavaScript`. It is set once the model is ready.
- Record a GPU result only when the backend says WebGPU after the take finished. A CPU retry after a GPU failure is a separate result.

## Simulators and emulators

Agents with device tools can open an iOS Simulator or Android Emulator and drive it (list the devices, open one, then use the command it returns for taps, text and screenshots). Use them for layout, keyboard, rotation, tool switching and export flows. Do not use them as GPU, memory or speed evidence. Mark those checks **Not run** until a physical phone confirms them.

## Connect

- [ ] **Android Chrome, local.** Run `npm run dev` on the computer. Enable USB debugging, connect by data cable, unlock and authorize. In desktop Chrome open `chrome://inspect/#devices` → **Discover USB devices** → **Port forwarding**. Map phone port `8787` to `127.0.0.1:8787` (use Wrangler’s port on the right). Enable forwarding → **Done**. Open `http://localhost:8787/voice` on the phone. Check `/health` reports `local`. Remove forwarding and restore debugging settings afterward. [Chrome guide](https://developer.chrome.com/docs/devtools/remote-debugging/local-server)
- [ ] **Android Chrome and iPhone Safari, hosted.** Match [health](https://tooldrawer.app/health) → `release` to the intended SHA. Open [Text to Speech](https://tooldrawer.app/voice) on each phone. For diagnostics use [Safari Web Inspector](https://webkit.org/web-inspector/enabling-web-inspector/).

## Private iPhone proof before publication

Use a dedicated QA iPhone and a clean Mac checkout at the full commit you intend to test. Get authorization for phone control, synthetic speech, downloads and the private preview first. Pair and unlock the phone, enable Web Inspector and Remote Automation, and set `QA_IPHONE_UDID` privately. Use the usual project and CLI dependencies. Leave SafariDriver ports 51963–51965 free.

Use an existing HTTPS Tailscale Serve origin on this Mac, restricted to the QA devices. Its root must proxy to a dedicated loopback port such as `http://127.0.0.1:8787`. Keep Funnel off. Set `PRIVATE_ORIGIN` to that origin without a trailing slash. Serve the clean checkout there with `npm run dev -- --ip 127.0.0.1 --port 8787 --var RELEASE_SHA:$(git rev-parse HEAD)` in a separate terminal, with the default metrics switches off and no production secrets. Stop the Worker when finished. The proof never configures sharing or deploys.

```sh
npm run proof:iphone -- --origin "$PRIVATE_ORIGIN" --sha "$(git rev-parse HEAD)"
```

Append `--preflight` to stop before Safari. Preflight checks the device setting, local tools, Serve mapping, clean HEAD, UI source hash, preview health and served JavaScript. Only the full run establishes pairing. It requires physical iPhone capabilities and the audit mark, checks the preview from Safari and rechecks build identity after each proof and at the end. Each proof gets a fresh audit ID. Local CLI helpers suppress outbound diagnostics. The browser uses the preview collector and the usual model hosts. The retry test clears Cache Storage on this origin and interrupts a real download. Use a fresh QA profile that permits detailed reporting for the retry events.

| Tool | Sample or script | Chosen file | Interrupted download |
| --- | --- | --- | --- |
| Text to Speech | WAV | Text input | Cold voice model |
| Speech to Text | TXT | WAV | Untested |
| Background Remover | PNG | PNG | Untested |
| Clean Up Audio | WAV | WAV | Untested |
| Image Upscaler | PNG | PNG | Untested |
| Remove Fillers & Pauses | MP4 | Untested | Untested |
| Add Captions | MP4 | Untested | Untested |
| Reframe Video | MP4 | Untested | Untested |
| Find Video Moments | Ranked JSON | Untested | Untested |
| Identify Speakers | Speakers and turns JSON | Untested | Untested |
| Remove Background Music | Voice WAV | Untested | Untested |

The table describes automated coverage. Read `dist/private-iphone/<sha>/<run>/report.json` for actual checks and the adjacent per-proof receipts and saved files. A failure stops the suite and leaves remaining cases untested. These results stay outside production proof history. They cannot establish signed-in host acceptance, PostHog delivery, use of the native picker or reopening a download from Files. Check those separately. The sample judges below check structure for moments and speakers and levels for separated voice. Review accuracy and separation by hand.

## The website's tools on a physical iPhone

`npm run proof -- --only iphone-six` runs every tool on the phone in Safari against https://tooldrawer.app. Each tool uses its own page and its built-in sample. Each tap is a trusted activation, and each result is saved with the tool's own Save. The page catches the saved file before iOS shows a download sheet. The Mac then checks it:

| Tool | Checked in the saved file |
| --- | --- |
| Text to Speech | 16-bit mono 24 kHz WAV, a duration that fits the script, audible levels, and the script's words in a local transcription (WER ≤ 0.2) |
| Speech to Text | Sample transcript WER ≤ 0.15, in the TXT and on screen |
| Background Remover | PNG at the photo's size, transparent corners, plausible clear and solid fractions, no backdrop color in the subject |
| Clean Up Audio | Clean WAV as long as the input, not silent, speech level kept, noise floor at least 10 dB under the original |
| Image Upscaler | Exactly 4× the input, and shrunk back it matches the input (PSNR ≥ 30 dB) |
| Remove Fillers & Pauses | MP4 as long as the panel says and at least 1.5 s shorter than the sample, picture and sound ending together, no quiet stretch of 1.5 s, both “ums” gone and all four spoken lines whole |
| Add Captions | MP4 of the sample's 4.6 seconds, picture and sound ending together, with the gold highlight drawn into the picture |
| Reframe Video | MP4 at 720 × 1280 and the sample's full 10 seconds, with audible sound, showing only the right person at three moments: one scene changed by a tap and two framed automatically |
| Find Video Moments | Saved JSON includes at least one ranked moment |
| Identify Speakers | Saved JSON includes at least one speaker and one turn |
| Remove Background Music | Non-silent 16-bit PCM voice WAV at 44.1 kHz |

The Remove Fillers & Pauses run also checks the transcript on screen (WER ≤ 0.15), that **Remove fillers** cuts the two “ums” and no other word, that **Shorten pauses** adds a pause, and that the preview plays to its end. The Mac decodes the saved sound with `afconvert`, which comes with macOS, and searches it for each line and “um” of the sample. Safari reopens the file to check that the picture is not blank.

Remove Fillers & Pauses has not been run on a physical iPhone. Its first use downloads about 580 MB, and a phone may run out of memory. If the page reloads or the panel stops with a message, the receipt says so and the check fails.

Reframe Video has not been run on a physical iPhone either. Add Captions and Reframe Video fail at `open` until a release has their pages. Reframe Video's sample opens without the models, so this checks the preview, the encoder and the save on the phone. Finding people in a chosen video needs a separate run.

Set up the phone as for the check above, and leave it unlocked with Safari able to open. Then run:

```sh
npm ci --prefix packages/tooldrawer        # once: the local transcriber for the voice check
export QA_IPHONE_UDID=<paired id>          # never commit it or put it in a receipt
npm run proof -- --only iphone-six --timeout-min 90   # Remove Fillers & Pauses alone can wait 15 minutes for its models
npm run proof -- --mutate-only --only iphone-six
```

The proof starts its own `safaridriver -p 51963` and stops only that process. Set `QA_SAFARIDRIVER_URL` to use a driver that is already running. Only one session can drive the phone at a time. If the phone is locked or Remote Automation is off, the session is refused and the proof fails with the driver's message. Unlock the phone and run it again.

The run marks its tab with `td_probe=audit` and a QA run id. It opts in to detailed reports only when the browser sends neither GPC nor Do Not Track. It holds back any report without the audit mark and counts it. A check fails on any unmarked report. Production cannot be patched, so each mutation injects a script into the tool page before the first tap. The script zeroes the WAV PCM, encodes blank canvases, keeps only the first word of each model result, or saves the video that was opened in place of the new one. Each one must fail its tool's output checks.

The receipt (`dist/proof/<stamp>/iphone-six/receipt.json`) records each tool's pass or fail, the step where it stopped, time from tap to saved file, `data-backend` where the tool exposes it, the production release before and after the run, and the iOS version. The saved files sit next to the receipt, outside Git. To drive the phone without the proof, run `node scripts/qa-iphone-six.mjs`; `IPHONE_SIX_ONLY=voice,cutout` runs a subset.

## Chosen files on a physical iPhone

People usually bring their own file, not the sample. `npm run proof -- --only iphone-files` gives Speech to Text, Background Remover, Clean Up Audio and Image Upscaler a synthetic file on the same phone, against production. The Mac makes each file from fixed numbers, so the right result is known exactly. The bytes are copied into the page, wrapped in a `File` and set on the tool's own file input, which then fires `change` as the iOS picker does. WebDriver cannot drive the picker itself. The tool runs, its own Save is tapped and the saved file is scored on the Mac:

| Tool | Input | Checked in the saved file |
| --- | --- | --- |
| Speech to Text | A fictional 17-word sentence spoken by the local Text to Speech CLI (`packages/tooldrawer`), as a 24 kHz WAV | WER against that sentence ≤ 0.15, in the TXT and on screen |
| Background Remover | A 641 × 481 PNG of a shaded mug with a handle on a striped, graded backdrop | Same size, alpha IoU with the known subject mask ≥ 0.9, ≤ 3% of the backdrop kept, ≤ 5% of the subject lost |
| Clean Up Audio | Another spoken sentence at 48 kHz with 1.5 s and 1 s of room around it, plus seeded white noise at −32 dBFS | 16-bit 48 kHz WAV, same length, noise floor in the noise-only room ≥ 15 dB lower, correlation with the clean speech ≥ 0.9 and above the noisy input's, speech level kept within 6 dB |
| Image Upscaler | A detailed 211 × 157 PNG: grades, rings, a fine checker, thin strokes and dots | Exactly 844 × 628 named `*-upscaled.png`, and box-shrunk back it matches the input (PSNR ≥ 30 dB) |

```sh
npm ci --prefix packages/tooldrawer        # once: the local speech that makes the audio inputs
export QA_IPHONE_UDID=<paired id>          # never commit it or put it in a receipt
npm run proof -- --only iphone-files
npm run proof -- --mutate-only --only iphone-files
```

The proof starts its own `safaridriver -p 51964` and stops only that process. It marks reports as an audit probe the same way as the `iphone-six` proof. Each mutation corrupts the result inside the page while keeping its size, corners and levels, so only the comparison with the known answer can catch it. Speech to Text drops every second word, Background Remover moves the cutout 12% to the right, Clean Up Audio mixes −36 dBFS noise back in or muffles the speech through a 300 Hz low-pass, and Image Upscaler draws its result one input pixel off or one row short. The receipt, the generated inputs and the saved files sit in `dist/proof/<stamp>/iphone-files/`, outside Git. To drive the phone without the proof, run `node scripts/qa-iphone-files.mjs`; `IPHONE_FILES_ONLY=cutout,upscale` runs a subset.

## A dropped voice download on a physical iPhone

`npm run proof -- --only ios-retry-device` checks the voice download retry on the phone in Safari. By default this proof builds this checkout (`npm run build:ui`) and `scripts/qa-iphone-retry.mjs` loads that build into the released `/voice` page. The driver opens a script-free tooldrawer.app document first and installs its hooks there. It then writes the released `/voice` page into that document, with the build's `tools.js` inline and every chunk name mapped to a blob of the build through an import map. Model files, workers and reports still use tooldrawer.app. With `IPHONE_RETRY_CODE=production` the released `tools.js` loads unchanged, which shows the released behavior.

The first inference worker holds its model requests until the tap on Save WAV (`IPHONE_RETRY_WHEN=tap`), then sends them to a port on the phone that refuses connections. With `open`, it drops the background load the page starts when it opens. WebKit rejects each request with its own `TypeError`. On iOS 27.0.1 every unreachable target tried (a refused port, an unknown host, an unroutable address, a 10-second timeout), in the page and in a worker, gave `TypeError: Load failed`, which the classifier already names `fetch_failed`.

```sh
npm ci --prefix packages/tooldrawer        # once: the local transcriber for the WAV check
export QA_IPHONE_UDID=<paired id>          # never commit it or put it in a receipt
npm run proof -- --only ios-retry-device
npm run proof -- --mutate-only --only ios-retry-device
IPHONE_RETRY_CODE=production IPHONE_RETRY_SECOND_TAP=1 node scripts/qa-iphone-retry.mjs   # the released behavior
```

The driver starts its own `safaridriver -p 51965`. The receipt (`dist/proof/<stamp>/ios-retry-device/receipt.json`) records the WebKit error name and message, the text the page showed (its own fixed advice), the label fields of each report, how many inference workers started, which model files each one requested, and the saved WAV's levels. The WAV sits next to it, outside Git.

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

## Grok Bot Transcribe on a physical iPhone and desktop

Speech to Text runs Moonshine in plain JavaScript there (`src/tools/moonshine-js/`). Record the app build, iOS version, release, cold or warm start, and the times below. Keep the phone and account details private.

- [ ] Ask Grok to transcribe audio so it opens the ToolDrawer Speech to Text card. Tap **Try an 11-second sample**. The transcript must read “And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.” Record the time from tap to transcript, cold and again warm.
- [ ] During the cold run, note whether the card stays responsive (scrolling, Cancel) and whether the page reloads on its own. A reload is a memory crash.
- [ ] **Choose audio** with a synthetic recording of about 20 seconds. Check the words and the replay.
- [ ] **Record** a short synthetic phrase. On iPhone the card blocks the microphone, so Record must say it uses the camera to capture sound and open the system camera in video mode. Record about 5 seconds, tap Use Video and check the transcript. Tap Record again: it must open the camera directly. On desktop, a blocked microphone must say so and Choose audio must still work.
- [ ] Repeat the sample on Grok Bot desktop (blob worker). Its reports should show `backend: javascript` and `model_id: moonshine`.

## Repeat per browser and build

- [ ] **Text to Speech.** Play Draft check, switch mid-generation to Pitch and play again. Hear only Pitch. Pause, resume, save and replay the WAV in Files. Time tap to audible speech before and after reload.
- [ ] **Layout.** Edit with keyboard open, rotate, background and return. Verify draft, playback, save and tool switcher remain accessible.
- [ ] **Speech to Text.** Deny microphone access. Run the sample and compare opening words. Allow recording, capture synthetic speech, stop and verify microphone release.
- [ ] **Model runtime.** Record the backend, cold or cached start and time to first audible word. Reload and confirm the cached run downloads nothing new. Turn on data saver and confirm nothing downloads before Play.
- [ ] **Clean Up Audio.** Run the sample. Switch between Original and Cleaned mid-sentence. Save the WAV, play it from Files and check that it is as long as the original.
- [ ] **Background Remover.** Run the sample. Check the edges on White and on Dark. Save the transparent PNG and reopen it over another color.
- [ ] **Image Upscaler.** Run the sample. Compare Original and Enhanced. Save the PNG and check it is four times as wide, or three times in a chat panel.

## Hosted MCP in real chats

- [ ] Enable `https://tooldrawer.app/mcp` without authentication in authorized, signed-in [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) and [ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt) accounts. Test each phone client separately. Mark unavailable connectors **Blocked** and explain why.
- [ ] Ask ToolDrawer to read “The red kite flew home.” Verify `read_aloud`, matching inline text, audible playback and saved audio.
- [ ] In a fresh chat request `find_tool` for “transcribe”, then `open_tool` with `tool_id=transcribe`. Run the sample inline. Where available, tap **Send to chat** and verify the assistant quotes the opening words.
- [ ] Record actual calls and inline outcomes. Score any `webUrl` fallback separately. Simulations cannot establish a host pass. [More cases](connector-submission.md#manual-acceptance)

## Keep minimal proof

- [ ] Log UTC, phone model, OS, client version, local SHA and edits or hosted release, route/tool, sample, timings, expected vs. observed result and first failing step. Keep sanitized crops and sample exports locally outside Git. Exclude account details, notifications, chat history, tokens, raw traces and mic recordings.
