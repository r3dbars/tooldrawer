# A component guide for ToolDrawer

Use this guide to apply the [ToolDrawer design philosophy](app-design.md). Start with the controls the app already has. Share the behavior people expect to carry from one tool to another. Let each tool decide what the person needs to see.

For the full path from idea to shipped tool, see the [new tool playbook](new-tool-playbook.md).

## Kit

Reach for these before writing a control. Paths are from the repo root. Each piece works on phone and desktop, on the website and in the chat panel, unless the row says otherwise.

### The panel shell

| Piece | Where | Use it when | API |
| --- | --- | --- | --- |
| Tool entry | `src/tools/drawers.js` | Every new file tool. One entry feeds the switcher, the site, MCP discovery and routes. | `drawer({ id, name, category, model, tagline, keywords, examplePrompt, accept, pick, formats })`. It drops any other field, so add `size` and `multiple` beside it: `{ ...drawer({…}), size, multiple: true }`. |
| Registry | `src/tools/registry.js` | Only for a tool with its own panel, like Text to Speech or Speech to Text. | `{ id, mcpToolName, label, path, model, size, mount }` in `TOOL_REGISTRY`. |
| Drawer shell | `src/tools/studio.js` | Default for file tools. You get the file picker, Try a sample, drop and paste routing, Cancel, Retry, Start over, the status line and URL cleanup for free. | `mountDrawer(tool, options)`. Your code receives `ctx`. |
| Job context | `ctx` from `mountDrawer` | Inside your tool function. | `ctx.status(text, fraction?)`, `ctx.show(...nodes)`, `ctx.url(blob)`, `ctx.cleanup(fn)`, `ctx.guard(unsaved)` to ask before Start over or a new file discards edits, `ctx.signal`, `ctx.run(work)` for a later step, `ctx.measure?.(check, items, issues)`, which is missing when reporting is off. |
| Protect corrections | `src/tools/controls.js` | A custom panel holds edits that a new input could replace. | Create `ask = editGuard(id)` once. Call `ask(message, replace, label)` for a changed result. Keep editing and Escape preserve the work. Keep the original available if processing the new file fails. |
| Panel members | `src/ui/app.js` (`def.mount`) | A custom panel. The app reads these from the object your panel returns. | [What a panel returns](#what-a-panel-returns) lists all of them. |
| Warm model | `src/tools/warm.js`, `inference.js` and the `warm` table in `studio.js`; on the website also `src/ui/model-note.js` | A model that should be ready before the job. In a chat, opening the panel loads only a saved copy. On the website the model line loads it on open, or on Choose if opening did not, and shows any download. Both skip slow connections and data saver. | The drawer shell does this for you: `prepareModel(type, tool)` in a chat, `preloadModel(report, signal, savedOnly)` for the model line. Underneath: `prepare(key, spawn, message)`, `claim(key)`, `keep(key, worker)`, `release(key)`. |

### Controls and output

| Piece | Where | Use it when | API |
| --- | --- | --- | --- |
| Element helpers | `src/tools/controls.js` | Drawer rows and buttons. | `el(tag, class, text)`, `button(label, fn, primary)`, `line(...nodes)` for a row, `editor(text, label)` for text people can change. |
| Privacy and download line | `src/tools/studio.js` | Say what stays on the device. On the standalone site, use the shared model line below for download details. | `privacyLine(tool)` gives "Your photo stays on this device". `downloadHint(tool)` gives "First use downloads about 44 MB". Both come from the tool's entry. When its accepted types do not name the input well, add a case to `inputNoun(tool)`. |
| Website model download | `src/ui/model-note.js`, `src/tools/model-storage.js` | Show the model link, download size, progress, cancellation and removal on the open tool. | Register the model and its cache keys, set `downloadMB` and return `preloadModel(report, signal, savedOnly)` from the panel. |
| Save a file | `src/tools/controls.js` | Every download. It counts the export, handles chat hosts that save for us and shows Saved or Download started. | `save(blob, name)` |
| Name a file | `src/tools/controls.js` | Every download made from a person's file. | `outputName(file.name, "cutout.png")` turns `mug.jpg` into `mug-cutout.png`. |
| Pictures | `src/tools/local-vision.js` | Open a photo, or turn a canvas into a PNG. | `await raster(file)` gives a canvas. `await png(canvas)` gives the file. In Safari it works in a worker, because Safari's own encoder holds the page. |
| Compare two pictures | `src/ui/components/image-compare.js` | A result beside its original, with a divider, zoom and arrow keys. Image Upscaler shows it on the website only. | `imageCompare(original, enhanced, alpha, onZoom)` takes two canvases and returns the view. |
| Let the page breathe | `src/tools/controls.js` | Page work longer than a frame. Do a few milliseconds, then wait. It also keeps its speed in a hidden tab. | `await nextTask()` |
| Copy, Save TXT, Send to chat | `src/tools/controls.js` | Any text result in a drawer. Handles Copied, a blocked clipboard and a late host connection. | `actions(ctx, textarea, name)` returns `{ bar, resetFeedback }`. Use `appendShare(ctx, bar, button)` for another Send button. |
| Slider and picker safety | `src/tools/controls.js` | Any range input. Any reused file input. | `scrollSafe(input)`, `resetPicker(input)` |
| Follow the current word | `src/tools/controls.js` | Text that tracks playback. Never fights a swipe. | `const follow = followWords(scroller); follow(wordNode)` |
| Media player | `src/tools/transport.js` | Playback in a drawer, with scrub and clock. Used by Clean Up Audio and Add Captions. | `transport(media, plot, { onTime, onControl })`. To draw the sound, put `waveform(samples)` in `plot`. |
| File formats | `src/tools/formats.js`, `src/tools/encode-wav.js` | SRT, VTT and WAV. | `subtitles(rows, vtt)`, `encodeWav(chunks, sampleRate)` |
| Open in the browser | `src/tools/controls.js` | When a chat host blocks something. Gives one working way forward. | `options.browserLink()` inside a drawer. |

### Keys, progress and review (the speech-app pack)

These carry the physical key feel. The two speech tools use most of them. Clean Up Audio and the video tools use `actionKey`. The photo tools use `button` and `line`.

| Piece | Where | Use it when | API |
| --- | --- | --- | --- |
| Action key | `src/ui/components/controls.js` | One leading action with the held-key feel. | `actionKey(label, { primary })`. Bind `click` once. Put it in a `.transport.td-keys` row. |
| Icon | `src/ui/components/controls.js` | A line icon inside a key or button. | `glyph(path, className)` gives SVG markup. Use fixed paths, never text from a person. |
| Playback keys | `src/ui/components/controls.js` | Play, speed and Save WAV for generated audio. | `playbackKeys(prefix)`, then pass the `prefix-speed` button to `setupSpeedKey(button)` from `src/ui/tape-keys.js`. |
| File and record keys | `src/ui/components/controls.js` | Choose file plus microphone. | `inputKeys(prefix, label)` |
| Text exports | `src/ui/components/controls.js` | Copy and Download TXT with on-button confirmation. | `textExports(prefix, label, { share, compact })`, then `flashDone(button, status)` on success. |
| Failed send | `src/ui/components/controls.js` | Send to chat failed and the message may be out of view. | `revealSendError(alert)` |
| Website processing | `src/ui/components/model-progress.js` | Use the completed fraction when measured. Single-pass inference can supply input units for an estimated percentage. Show the number and percent sign, and identify estimates in the accessible value. File reads and setup use elapsed time. | Drawers call `ctx.status(label, fraction)`. Custom tools use `processingMeter(host, toolId)`, call `finish()` when the result is ready and `reset()` on cancellation or failure. |
| Model download | `src/ui/components/model-progress.js` | A download with a known size. | Drawers call `ctx.status(label, undefined, transfer)`. Custom tools call `showTransfer(host, { received, total })`. |
| Progress | `src/ui/components/controls.js` | Measured work with Cancel. | `progressPanel(prefix)` or `progressTrack(prefix)`, then `setProgressFill(fill, percent, readout)`. |
| Recovery | `src/ui/components/controls.js` | A failure where the input survived. | `recovery(prefix, message, retryLabel)` |
| Original audio | `src/ui/components/review.js` | Let people hear the source beside the result. | `reviewPlayer(prefix)`, `bindReviewPlayer(node, onError)` returns `{ audio, load, waveform, clearAudio }`. |
| Header | `src/ui/components/header.js` | Built once by the shell. Do not add another. | `toolSwitch`, `soundSwitch` |
| Sound button | `src/ui/components/header.js` | The one sound effects button for any page: app header, home and craft pages. Style it per page. | `soundButton({ className, title, text, solid })`, then `setupSound()` from `src/ui/sfx.js`. |
| Media clock | `src/ui/components/clock.js` | Any minutes and seconds readout: players, recording timers, sample countdowns. | `formatTime(seconds)` gives `1:05`, and `0:00` for missing values. To compare two lengths, `formatTenths(seconds)` gives `1:05.3`. |
| Key feel and sound | `src/ui/tape-keys.js`, `src/ui/sfx.js` | Installed once by the shell for every `[data-key]` button. | `setupSpeedKey(button)`, `tick()` |

### What a panel returns

`mountDrawer`, `createVoiceTool` and `createTranscribeTool` each draw a panel and return an object. The app reads these members from it. `mountDrawer` returns the ones a file tool needs. The app skips a missing member without an error, so go through the list when you write a panel of your own.

| Member | When the app uses it | What it does |
| --- | --- | --- |
| `onActivate()` | The tool opens, or the browser brings the page back. | Shows the current state. |
| `onDeactivate()` | Another tool opens, the person leaves the page or the chat closes the card. | Stops the job, recording and playback. |
| `dispose()` | The chat closes the card, after `onDeactivate()`. | Lets go of audio, workers and object URLs. |
| `onStandaloneReady()` | Once the page is set up, on the website only. | Finishes what differs from the chat card. |
| `onHostConnected()` | Once the chat answers. | Shows Send to chat if `isConnected()` says the chat takes text. |
| `onHashChange()` | The part of the website's address after `#` changes. | Names the sample a homepage link promised. |
| `onResize()` | The page changes size. | Lays the panel out again. |
| `acceptFiles(files, sample, pasted, again, via)` | A file is dropped, pasted or handed over by another tool. | Opens it as if the person chose it. The app passes `(files, false, false, false, via)`, with `"drop"`, `"paste"` or `"other"` as `via`. |
| `transcribeFile(file, via)` | The same, for Speech to Text only. It also gets a file dropped on Text to Speech. | Opens the recording. |
| `applyInput(args, { host })` | Text or a voice comes from the address, the chat or another tool. | Uses it. Returns `false` to keep the person's own text. |
| `changes` | The chat sends the same request again. | Counts the person's edits and runs, so a late copy cannot claim a result they made. |
| `prepareOnOpen()` | The chat asks for the tool that is already open. | Loads the model. |
| `preloadModel(report, signal, savedOnly)` | The website's model line wants the model ready. | Loads it and calls `report({ received, total })`. With `savedOnly` it downloads nothing. Gives `true`, `false` if the model did not start, or nothing if there was nothing to do. Leave it `undefined` in chat builds. |
| `modelReady` | The model line, and the tool list inside chat. | Says whether the model is loaded. |
| `modelBusy` | Before the app deletes or unloads a model. | Says whether a job needs it. |
| `releaseModel()` | The person deletes the model, or clears downloads when there is no `clearCache()`. | Unloads the model. |
| `clearCache(deletion)` | The person clears downloads, or deletes the model when there is no `releaseModel()`. | Stops the job and unloads the model. For Clear downloads, `deletion` settles once the files are gone. |
| `isRecording` | Before a switch to another tool in chat, and before the model is deleted. | Says whether the microphone is on. |
| `hasAudioWork()` | Before Clear downloads, for Text to Speech only. | Says whether speech would be lost. The app then asks first. |

### Things a new tool must also touch

`npm run new-tool` makes these edits for you and marks what is left with `TODO(new-tool <id>)`. See [stage 6 of the playbook](new-tool-playbook.md#6-build-the-panel-from-shared-components).

- **Website model downloads.** Count the initial transfer in decimal MB, including required runtime files. At 1,000 MB or more, or when size is unknown, call `allowDownload(key)` before any user action can start the download. Use the same guard for smaller models so a model upgrade also respects the limit. The shared model line waits for a visible tool, skips slow connections and Data Saver, and remembers cancellation or deletion. Reuse any in-flight download when the person starts a job. Test a fresh visit, cancel, reload and first use.
- **WASM tools.** `canOpen` in `src/tools/studio.js` refuses every file tool in a chat that blocks WebAssembly and links to the website. There is no list to update. A custom panel makes its own `canCompile()` check.
- **Dispatch.** A file tool needs a `case` in the `switch` in `acceptFiles` in `src/tools/studio.js`. Without one, every file ends in "Unsupported tool."
- **Page load.** The server sends the tool's heading, an empty panel and its example result, so the page has its final shape before any script runs. If the panel is not about 191 px tall, give it a height next to `main:empty` in `src/ui/template.html`. `npm run qa -- page-load.spec.mjs` fails when something jumps.
- **Samples.** Add the sample to `src/tools/examples.js`.
- **Command menu.** A save button appears in the command menu only if its label matches the `SAVE` pattern in `src/ui/craft/actions.js`. Prefer an existing label such as `Save PNG`.

## Run the component gallery

Run `npm run components` and open `/components.html` on the local URL Wrangler prints. The gallery uses the app stylesheet and shared controls. It lives in `dist/component-preview` and stays out of the deployed assets. Restart the command after changing a template or gallery script.

Try a held press, keyboard activation, light and dark themes and Compact width. Play the bundled clip, change its speed and check that the original WAV still downloads. Choose a file or record a short take and listen back. The progress and recovery examples simulate a job. They never run a speech model. Use the actual tools for inference and chat checks.

Run `npm run qa -- component-pack.spec.mjs` for the gallery. Use [browser QA](browser-qa.md) to repeat the gesture in the affected tools.

## Use the pack in a tool

The shell installs the [header](../src/ui/components/header.js), sound preference and [press handlers](../src/ui/tape-keys.js) once. Keep your tool’s existing container. Start with one native key from [controls.js](../src/ui/components/controls.js).

```js
import { actionKey } from "../ui/components/controls.js";

const row = document.createElement("div");
row.className = "transport td-keys";
const clean = actionKey("Clean audio", { primary: true });
clean.addEventListener("click", cleanAudio);
row.append(clean);
container.append(row);
```

The tool supplies `cleanAudio` and owns its busy state. Use `disabled` while the action is unavailable. The key handles the press, release and sound through the shell. Bind the action to `click` once so touch, keyboard and assistive technology all use the same path.

For groups, use a short, unique, developer-defined prefix such as `clip`. The templates return HTML for the tool’s initial markup. Use static prefixes and icon paths. Set file names and result text with `textContent`. Scope lookups to the mounted tool.

| Need | Start with | Connect it to |
| --- | --- | --- |
| File and microphone | `inputKeys("clip", "Choose file")` | Provide `clip-formats` for the description. Bind `clip-pickBtn` and `clip-recBtn` to your picker and capture logic. Keep permission, stop and cleanup in the tool. |
| Playback | `playbackKeys("clip")` | Wire `clip-playBtn` and `clip-wavBtn`. Call `setupSpeedKey` on `clip-speed` and listen for `change`. Use the rate only for listening. |
| Progress and retry | `progressPanel("clip")`, `recovery("clip", message, retryLabel)` | Toggle `hidden` for each state. Call `setProgressFill(fill, percent, readout)` for measured work. Use `progressTrack` alone inside an existing display. Only offer retry when the input survived. |
| Original audio | `reviewPlayer("clip")` from [review.js](../src/ui/components/review.js) | Call `bindReviewPlayer` on `clip-listen` with an error handler. Use `load(blob, seconds)` and `waveform(samples)`. Call `clearAudio()` on disposal to pause and release the object URL. |
| Text output | `textExports("clip")` | Bind `clip-copyBtn` and `clip-txtBtn` to [copyResult and save](../src/tools/controls.js). Call `flashDone(button, status)` only if the action succeeded and the result is still current. Enable `share` only for an explicit chat handoff. |

The [gallery markup](../scripts/components.mjs) and [event handlers](../prototypes/components/gallery.js) show how these fit together without a tool engine. Keep gallery layout rules in the prototype. Put reusable styles in the shared stylesheets.

## What belongs in the pack?

| Part | Shared behavior | Each app decides |
| --- | --- | --- |
| Header | Outcome name doubles as the tool switcher. Speaker stays top right. One path to help. | Whether a sentence adds anything. “English audio or video” resolves a real limit. |
| Input | Accept the obvious gesture. Support a keyboard path. A sample is easy to replace. Protect existing work. | Editable script, file picker, drop target, microphone or content supplied by chat. |
| Action key | Stable target, immediate press, held state, release, focus and quiet feedback. One activation per gesture. | Which action leads and which can sit beside it. |
| Progress and recovery | Show the current stage beside the work. Keep Cancel reachable. Explain what survived and how to retry. | What can be measured, paused, retried or safely discarded. |
| Review | Give the person a direct way to inspect the result. Keep their place as they compare. | Scrub audio, inspect an image edge, compare versions or follow words. |
| Export | Say what will leave the app. Confirm beside the control. Keep the result available after a failed save. | Which format is useful and which actions the host supports. |

Do not render empty sections. Choosing a file can start the work. A tool with no useful settings needs no settings row.

## Check the action key

Try Play and Record in both speech apps. They share a feel, but one can start sound while the other needs silence.

| Try this | What should happen |
| --- | --- |
| Tap quickly, then hold for a second | The face moves inside a fixed target. A held key stays down until release. Its label never selects. Press and release sound like one physical gesture. |
| Move off the key, scroll, lose focus or cancel the pointer | The key returns. No stuck state, stray action or success cue. |
| Edit a script, then tap Play once | The tap plays the new text. Closing the keyboard never eats it. |
| Cycle playback speed, then start and stop recording | Each repeated tap lands on the same target, even when the label changes or another action appears. |
| Press with a keyboard or use a screen reader | Preserve native activation, visible focus and a name that describes the current action. Announce useful changes once. |
| Mute effects, start capturing or request reduced motion | Speech stays audible. Effects stay out of recordings. The key still shows its state without moving. |

Use 44 × 44 CSS pixels as the default hit area for custom touch controls. A smaller drawing can sit inside it. Check adjacent targets at 320 px and with the keyboard open. This design target follows [WCAG’s enhanced target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html). See also [pointer cancellation](https://www.w3.org/WAI/WCAG22/Understanding/pointer-cancellation.html) and [status messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html).

## Design for waiting, interruption and failure

- **Waiting.** Acknowledge the tap now. Show what is happening. Only show a percentage when the app can measure progress. Keep the draft readable. Announce stage changes without reading out every chunk.
- **Interrupted.** Stop the microphone when capture ends. Distinguish discarding a live take from cancelling work on a finished one. Aim to keep a recoverable take in the tab until the person uses or discards it. Offer “Transcribe again” when they can reuse the same audio. After a failed model download, offer Retry for a chosen file or the sample too, but not for a file that cannot be read.
- **Empty.** Explain what to try. Never let “No speech detected” become the text someone copies.
- **Replaced.** Start A, cancel it, then finish B. A late response from A must never change B’s display, playback or download.
- **Restricted.** If recording is blocked, keep Choose file in reach. If a host cannot run the tool, give one working way to open it. Share only on an explicit tap. A late host connection must never turn Copy into Send.

## Where to start in the code

1. **Keep both builds in view.** [The build script](../scripts/build-html.mjs) includes the base styles and theme in chat. The site adds the craft layer. Put shared color roles, spacing, key sizes and focus rules where both builds receive them. Preserve contrast in light and dark themes. Check the embedded size budget.
2. **Extend the existing keys.** [Key behavior](../src/ui/tape-keys.js), [sounds](../src/ui/sfx.js) and [transport styles](../src/ui/atelier/transport.css) already carry much of the feel. Use the shared key roles for color and sound. Keep IDs for events and accessibility. Keep one owner for each sound.
3. **Keep processing local to the tool.** [Text to Speech](../src/tools/voice.js) streams newly generated speech. [Speech to Text](../src/tools/transcribe.js) replays a source file. Clean Up Audio and Add Captions share seek and clock from [media controls](../src/tools/transport.js). Text to Speech keeps its own player. Speech to Text uses `reviewPlayer`. Reuse the shared one where the timelines agree. Keep each engine responsible for what is actually playable.
4. **Use the existing save and clipboard helpers** in [controls](../src/tools/controls.js). The browser can block a download after the app requests it. Report only what the app can confirm. Reopen the file in testing and check its contents.

## How a change earns wider use

Try a shared component in two tools that need it. For audio controls, start with both speech apps. Add new states to the gallery so reviewers can reproduce them. Compare phone and desktop, web and embedded, sound on and off. Fix a shared defect once, then show the failing gesture passing in both tools.

Try a third case with **Clean Up Audio**. Switch between Original and Cleaned at the same second, at matched loudness. Listen for missing consonants. Reopen the download and check which version it contains. If the controls can do that without inheriting a voice picker or transcript actions, the boundary is working.

For every app, measure a sample, a custom input and a return visit separately. For speech, time the first audible word and check for gaps through the last sentence. For a transcript, time the first visible words and the moment the full text can be copied. Include interruptions, failures and abandoned attempts. Use synthetic inputs in automation. Keep content out of metrics. Record physical-device and signed-in host observations separately in the [quality checklist](tool-quality.md).

### A short review to copy into a change

- **Job** — What was the person trying to finish?
- **Evidence** — Where did they hesitate, mis-tap or lose trust?
- **Shared behavior** — Which second app benefits from the same fix?
- **Exception** — What must stay different in this app or host?
- **Proof** — Which gesture did we repeat, on which device, and what did we hear or see when we opened the result?

This approach draws on [Linear’s work on hierarchy](https://linear.app/now/behind-the-latest-design-refresh), [its practice of reviewing small interactions together](https://linear.app/now/quality-wednesdays) and [GOV.UK’s criteria for shared components](https://design-system.service.gov.uk/community/contribution-criteria/).
