# What should people be able to finish in chat?

**Make something you can use without another subscription.** A person asking for a voiceover should leave with an audio file they can put in a video. They should never need to know which model made it.

## The first run

A creator asks their assistant to write a 20-second script. After revising the copy, they ask for a voiceover. The assistant opens Text to Speech with the approved script. The creator previews a narrator, changes a line, listens again and saves the WAV from the same panel.

For a private script, open the panel empty and paste inside it. Chat messages and tool arguments may reach the provider and ToolDrawer server. File selection and inference happen on the device. Saving through a host or sending a result to the assistant is a separate, explicit action.

The full connector features voiceovers, transparent cutouts and audio cleanup. The focused Claude candidate features transcription, receipt spreadsheets and redaction. Its catalog excludes speech generation under the [Anthropic directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy). Hosting a connector and getting listed are separate steps.

## What to try next

These are product proposals. Existing tools cover individual steps. The complete experiences still need implementation and testing.

| What someone asks for | What the panel should do | What needs proving |
| --- | --- | --- |
| “Make this fit my 20-second ad.” | Show the real duration after rendering. Let the creator try a shorter script, compare takes and save the chosen WAV. | Measure the exported file. The existing playback speed control changes listening speed only. |
| “Make these lines a conversation.” | Assign a narrator per speaker, fix one line, listen to the transition and export one track. | Reuse unchanged lines, preserve voice choices and avoid clicks at joins. |
| “Give me a clean clip of the customer saying yes.” | Find the quote, preview both sides of the cut, reduce noise and save the clip with a timestamp. | Keep timestamps tied to the original even if pauses are removed. |
| “Turn this interview into a shareable clip.” | Review the transcript, cut false starts and correct captions. Export captions and a matching video. | Existing tools can edit audio and export subtitles separately. Test video encoding, audio sync and memory before promising video export. |
| “Make these photos ready for my shop.” | Cut out each product, align it, apply matching margins, then download all required sizes together. | Preserve transparent edges, avoid clipping tall objects and reopen every exported size. |
| “Make this safe to send to support.” | Detect names and account details in screenshots, let the user add masks, then review the flattened images alongside the report. | Verify the exported pixels and text. Require review before sharing. |
| “Give me a listening copy of this course.” | Pick readings and sections, skip repeated headers and choose a narrator. Save chapters and a listening order. | Resume long work without losing completed chapters or retaining private sources unexpectedly. |
| “Prepare my expenses for reimbursement.” | Match receipts to charges, inspect missing or uncertain amounts and export a corrected expense report. | Check currencies, repeated charges and rounding. Never silently merge ambiguous records. |

## Higher-cost experiments

- **Separate vocals from backing music.** A [browser implementation of HTDemucs](https://github.com/Sajadapp/Vocal-Splitter-Local) is a starting point. Test a short clip, measure memory on a phone and listen for bleed on both exported tracks.
- **Improve noisy speech.** Compare the current cleaner with [DeepFilterNet3 in WebAssembly](https://github.com/boredland/noise) using the same clips and matched loudness. Keep the current option if listeners prefer it or the larger model misses the device budget.
- **Replace a video background.** Test [MediaPipe video segmentation](https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter/web_js) and [WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API/Using_the_WebCodecs_API) on short clips. Check hair, hand motion, flicker and audio sync in the saved file.

These references establish starting points only. Check redistribution rights, model licenses and host permissions before shipping. If a device cannot run a job, explain the limit before requesting the person's file. Never switch to remote inference silently.

## How to decide what ships

Test with someone who would otherwise open a separate paid app. Can they get from a normal sentence to a useful, verified file in one chat panel? Record the time to first usable preview, first download size, finished export and any need to leave chat. Run cold and warm trials on desktop and a phone. Keep browser, simulated host and signed-in host results separate. A panel opening counts as a start. Success means the person can reopen the export and use it for the intended job.
