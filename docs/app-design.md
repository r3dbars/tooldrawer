# ToolDrawer design philosophy

You have a voice memo. You need the address halfway through it. You choose the file, find the street name, replay a few seconds and copy the words.

That replay explains our taste. **Play the recording** and **Read aloud** both make sound. Only the original can tell you whether the speaker said *fifteen* or *fifty*. Keep it within reach. Leave the new voiceover for Text to Speech.

**Every control should help someone produce, check or keep the result.** If removing a control makes a task easier, take it out. If someone loses the ability to trust their result, restore that ability.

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
