# ToolDrawer design philosophy

You have a voice memo. You need the address halfway through it. You choose the file, find the street name, replay a few seconds and copy the words.

That replay explains our taste. **Play the recording** and **Read aloud** both make sound. Only the original can tell you whether the speaker said *fifteen* or *fifty*. Keep it within reach. Leave the new voiceover for Text to Speech.

**Every control should help someone produce, check or keep the result.** If removing a control makes a task easier, take it out. If someone loses the ability to trust their result, restore that ability.

## Agent-first product rules

Build a library of local capabilities that people can use directly and their agents can combine. The person describes the outcome. The agent chooses the steps. A skill can teach a useful sequence once. Each tool stays simple even when it takes several models to do the job well.

Use these seven questions to decide what to build and [how to check it](tool-quality.md#agent-execution-and-handoff).

1. **Can we explain the job in one sentence?** Name the input and the useful result. “Shorten long pauses and remove ums from a talking-head video, then save an edited copy.”
2. **Can a person use it without knowing the model?** Give them an obvious start, a way to check the work and a result to keep. Choose the model and hardware for them.
3. **Can an agent finish without a graphical interface?** Given authorized inputs, the CLI and local MCP must let an agent run the job, detect failure and verify the result. The website and chat panel are for people. Opening a panel, sending a link or scripting clicks never counts as agent execution.
4. **Can another tool use the output directly?** Describe accepted inputs and produced formats. Save a file the next tool can open unchanged. By default, return a short result with the file path, status and useful counts. Let the agent explicitly request excerpts or the full contents. Saving a transcript should never force the agent to read it.
5. **Can one decision cover hundreds of files?** Let local code repeat the work, keep track of successes and retry failures safely. Ask for judgment only when the job actually changes. Keep batch controls out of the single-file experience.
6. **Can it run locally for free?** Use the person's CPU or a tested GPU path without an account, API key or per-file fee. Never silently switch to a hosted model. The [Pro exception](new-tool-playbook.md#5b-pro-too-big-for-a-device) requires evidence that local execution falls short and explicit approval.
7. **What new outcome does it unlock with another tool?** Name one useful combination a person would ask for. Make the descriptions and input and output formats clear enough for an agent to discover the steps from the goal alone. One good pairing is enough.

### What that looks like

“Clean up this interview and give me subtitles that match.” An agent can run Remove Fillers & Pauses, then pass the saved MP4 to Speech to Text for an SRT file. The captions follow the shorter timeline. The person never has to specify the order or move files between tools.

“Transcribe the last 18 months of meetings.” The target is one local job for 100 recordings. Save the transcripts, report which files need attention and stop there. If the person later asks when a deadline changed, the agent can request just the relevant passages. This keeps hours of speech and text out of the agent's context until needed.

These are design requirements. Check [current CLI and local MCP behavior](agent-cli.md) before promising a workflow. Remove Fillers & Pauses needs 0.8.0 or later. Reframe Video, batches and short replies need 0.9.0 or later.

### The local tools against these rules

This is an audit of the source checkout on December 22, 2026, from its code and schemas. It isn't a record of test runs. All of them run locally for free, save a file another tool can open and work as a CLI `batch` step.

| Tool | Job in one sentence | Useful next step | Limits to plan around |
| --- | --- | --- | --- |
| Text to Speech<br>`speak` | Read an English script aloud and save a WAV. | `transcribe` for subtitles that match the voiceover | 30,000 characters. Preset voices only. A batch reads UTF-8 `.txt` files. |
| Speech to Text<br>`transcribe` | Turn an English recording into a transcript or timed subtitles. | `speak` to hear a plain text transcript in a clear voice | 12 hours. No speaker labels or translation. Anything but WAV needs ffmpeg. |
| Background Remover<br>`cutout` | Remove the background from a photo and save the subject as a PNG. | `upscale` to enlarge a small cutout | One main subject. iPhone HEIC photos work. A large cutout is over the upscaler's limit. |
| Clean Up Audio<br>`clean-audio` | Reduce background noise in a voice recording and save a WAV. | `transcribe` for text that matches the cleaned recording | 12 hours. Saves sound only, even from a video. Anything but WAV needs ffmpeg. |
| Image Upscaler<br>`upscale` | Enlarge a small image up to 4×. An opaque JPG or HEIC saves as a JPG. Other images save as PNG. The CLI saves a PNG. | `cutout` to isolate the subject at the larger size | 12 MB, 1,024 pixels per side and, on a phone or tablet and in the CLI, 600,000 pixels in total. iPhone HEIC photos work. |
| Remove Fillers & Pauses<br>`edit-video` | Cut filler words and long pauses from an English talking-head video and save an MP4. | `transcribe` for subtitles that match the edit | 30 minutes. Needs desktop Chrome, usually on a Mac or Windows computer, and a 580 MB download. Agents and the command choose words by number. Clicking words needs the browser editor. |
| Reframe Video<br>`reframe-video` | Crop a wide video to a vertical 9:16 MP4 that follows the person talking. | `transcribe` for subtitles that match the vertical video | 30 minutes. Needs desktop Chrome, usually on a Mac or Windows computer, and a 23 MB download. |

What the audit leaves open:

- **A batch shares settings.** A folder can use one voice, target image width, solid background option or video pause policy. For different settings, group the files or use individual calls.
- **Matching file types aren't enough.** The agent has to compare lengths and image sizes with the limits above before it joins two tools.
- **Check the version before promising captions on the picture.** Since 0.10.0 an agent can burn them in with `add-captions` or local MCP `add_captions`. On an older copy it can only deliver a separate SRT or VTT. See [the steps](agent-cli.md#burn-captions-into-a-vertical-video).
- **Check the files.** Follow the [composition trials](agent-trials.md#testing-whether-an-agent-can-combine-local-tools) and [quality checklist](tool-quality.md#agent-execution-and-handoff). A successful call can still produce an unusable result.

## What we aim for

> The accessibility of Wikipedia. The craftsmanship of Linear. The simplicity of a calculator. The intelligence of modern AI.

- **Anyone can start.** Give each tool a link, a plain name and a useful first screen. Let people try it without an account, an install or their own file.
- **The details hold up.** The second tap lands where the first did. A held key stays down. The word, playhead and clock agree.
- **The job is obvious.** People can tell what goes in, what to do next and what they get to keep.
- **The app handles the technical choices.** Pick a suitable model for the device. Explain limits that affect the work, such as support for English speech.

## Write the way you’d explain it to a friend

Start with the job. “Paste your script and press Play” tells someone where to begin. Use the words on the button. After a setup step, say what they should see or hear so they can tell whether it worked.

When you explain why you built something, use the first person and name the problem. Someone can download a speech model for free and still have no idea how to hear a paragraph on their phone. Show how the tool fixes that. Save model names, protocols and hardware details for the moment someone needs them.

Be precise about what stays on the device, what gets sent and when. Keep plans separate from what someone can use today. Read the copy aloud and cut anything you wouldn’t say.

## One job, wherever you start

On the web, someone may arrive empty-handed. Give them a useful sample or an obvious way to start. In chat, they may have already handed us a script. Open it ready to play. Asking them to paste it again wastes the reason they opened the tool there.

Keep familiar actions in familiar places. Give the work more room in a small chat panel. If the host cannot do something, offer one useful way forward. Let the person decide what goes back to the conversation.

## How the first two apps differ

| Decision | Text to Speech | Speech to Text |
| --- | --- | --- |
| Where do I start? | Play the sample script or replace it with my own. | Choose a file, record myself or try a sample. |
| What do I decide? | Whose voice reads it? I can listen before choosing. | Where does the sound come from? Choosing a file or stopping a recording starts the work. |
| How do I check it? | Follow the words, seek and replay a line. | Listen to the original beside selectable text. |
| What do I keep? | A WAV of my script in the chosen voice. | The displayed words, copied or downloaded as TXT. |

A waveform can be the main event in one app and a small reference player in another. Give it space in proportion to its role.

## What earns a place on screen?

**Show what starts the job.** Two input paths can serve one purpose. Skip the extra Transcribe button.

**Reveal a choice when it matters.** Open voices from the current voice. Put setup and storage in How it works. Surface a cost before someone commits if it could change their mind.

**Let people act on the work.** Tap the script to edit in compact chat. Keep the finished transcript easy to select. Scrub the waveform directly.

**Keep feedback close.** Copy becomes Copied. The speed key shows the new rate. The player explains a wait. Keep the result clear of suggestions for unrelated jobs.

**Keep the character.** Use quiet surfaces, a high-contrast main key and a gold accent for the active detail. Let the key sink, hold and return with a soft mechanical sound. A cursor moving through text stays silent. Keep the speaker switch in reach. Everything still makes sense muted.

## What happens on the second try?

A sample that plays instantly earns a few seconds of trust. Spend those seconds well. When someone pastes a long script, acknowledge the tap, show what is ready and keep the words on screen. Listen through the last sentence. A fast first word means little if the audio keeps stopping.

Protect the work when something goes wrong. If a download fails, keep the result. If the microphone is blocked, offer a file. If a retry can use the same recording, say so. When someone replaces the input, make sure an older job can never overwrite the new result.

## Before building another app

What will someone be able to do here that would be awkward in a text reply? Try to name the moment they need the tool, such as hearing a name pronounced or inspecting the edge of a photo.

> I have … I want … I can check it by … I leave with …

For Background Remover, try a photo of a dog on a rug. Check the fur against light and dark backgrounds. Download a transparent PNG. Open it on a new background to see whether the edge survived.

Hand someone a phone. Say nothing. Watch the first tap, the first hesitation and what they do with the file. If they miss a tap, lose their place or cannot check the result, fix that before polishing the icon.

## Building a new tool's panel

1. Write the "I have … I want … I can check it by … I leave with …" line first.
2. Start from the shared shell. Most tools are one entry plus one function inside `mountDrawer`. Build a custom panel only if the drawer cannot show the check.
3. Give the first screen one obvious start and a sample that works without a file.
4. Reuse the [Kit](component-guide.md#kit) for save, copy, progress, playback and retry. If something is missing, add it to the kit rather than to your tool.
5. Show one way to check the result beside it.
6. Keep the result after a failed save. Let a new input cancel the old job.
7. Try it at 320 px and on desktop, in the site and the chat panel, with sound on and off. Open the exported file.

See the [component guide](component-guide.md), the [new tool playbook](new-tool-playbook.md) and the [quality checklist](tool-quality.md).
