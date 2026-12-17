# A component guide for ToolDrawer

Use this guide to apply the [ToolDrawer design philosophy](app-design.md). Start with the controls the app already has. Share the behavior people expect to carry from one tool to another. Let each tool decide what the person needs to see.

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

## Work through one component before making ten

Start with the **action key**. Use Play and Record as the two cases. They share a feel, but one can start sound while the other needs silence.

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
- **Interrupted.** Stop the microphone when capture ends. Distinguish discarding a live take from cancelling work on a finished one. Aim to keep a recoverable take in the tab until the person uses or discards it. Offer “Transcribe again” when they can reuse the same audio.
- **Empty.** Explain what to try. Never let “No speech detected” become the text someone copies.
- **Replaced.** Start A, cancel it, then finish B. A late response from A must never change B’s display, playback or download.
- **Restricted.** If recording is blocked, keep Choose file in reach. If a host cannot run the tool, give one working way to open it. Share only on an explicit tap. A late host connection must never turn Copy into Send.

## Where to start in the code

1. **Keep both builds in view.** [The build script](../scripts/build-html.mjs) includes the base styles and theme in chat. The site adds the craft layer. Put shared color roles, spacing, key sizes and focus rules where both builds receive them. Preserve contrast in light and dark themes. Check the embedded size budget.
2. **Extend the existing keys.** [Key behavior](../src/ui/tape-keys.js), [sounds](../src/ui/sfx.js) and [transport styles](../src/ui/atelier/transport.css) already carry much of the feel. Replace lists of tool IDs with explicit control roles as each control moves over. Keep one owner for each sound.
3. **Keep processing local to the tool.** [Voice](../src/tools/voice.js) streams newly generated speech. [Transcribe](../src/tools/transcribe.js) replays a source file. Reuse the seek, clock and accessibility behavior from [media controls](../src/tools/transport.js) where the timelines agree. Keep each engine responsible for what is actually playable.
4. **Use the existing save and clipboard helpers** in [controls](../src/tools/controls.js). The browser can block a download after the app requests it. Report only what the app can confirm. Reopen the file in testing and check its contents.

## How a change earns wider use

Try a shared component in two tools that need it. For audio controls, start with both speech apps. Keep a small page of real states for review, including held, busy, failed, empty and ready. Compare phone and desktop, web and embedded, sound on and off. Fix a shared defect once, then show the failing gesture passing in both tools.

Try a third case with **Clean Audio**. Switch between Original and Cleaned at the same second, at matched loudness. Listen for missing consonants. Reopen the download and check which version it contains. If the controls can do that without inheriting a voice picker or transcript actions, the boundary is working.

For every app, measure a sample, a custom input and a return visit separately. For speech, time the first audible word and check for gaps through the last sentence. For a transcript, time the first visible words and the moment the full text can be copied. Include interruptions, failures and abandoned attempts. Use synthetic inputs in automation. Keep content out of metrics. Record physical-device and signed-in host observations separately in the [quality checklist](tool-quality.md).

### A short review to copy into a change

- **Job** — What was the person trying to finish?
- **Evidence** — Where did they hesitate, mis-tap or lose trust?
- **Shared behavior** — Which second app benefits from the same fix?
- **Exception** — What must stay different in this app or host?
- **Proof** — Which gesture did we repeat, on which device, and what did we hear or see when we opened the result?

This approach draws on [Linear’s work on hierarchy](https://linear.app/now/behind-the-latest-design-refresh), [its practice of reviewing small interactions together](https://linear.app/now/quality-wednesdays) and [GOV.UK’s criteria for shared components](https://design-system.service.gov.uk/community/contribution-criteria/).
