# The first ten ToolDrawer experiences

Proposed review order. Keep the existing catalog available. Work through one app at a time and use the same controls on the web and inside chat. In chat, start with the work the user already approved. On the web, start with a sample or a file picker.

| Order | What the person wants | Existing tool | What to check in the finished work |
| --- | --- | --- | --- |
| 1 | Turn my script or document into speech | Text to Speech and Audiobook | Change a line after listening. Reopen the WAV and hear the new line once, in the selected voice. |
| 2 | Get a set of photos ready for my shop | Product Photos | Inspect each saved square for consistent scale, preserved edges and missing product parts. |
| 3 | Find the moment we agreed on a date | Clip the Proof | Play the clip against the source. Keep the full quote, context and correct timestamp. |
| 4 | Make a noisy recording easier to hear | Clean Audio | Compare at equal loudness. Listen for lost consonants and distorted speech. |
| 5 | Keep the good take | Edit by Words | Cut one of two repeated phrases. Listen across the join for missing syllables. |
| 6 | Caption my video | Caption | Replay the export and check sync at the start, middle and end. Check wrapping on a phone. |
| 7 | Separate singing from the backing track | Audio Separator (proposed) | Listen to each track for bleed, lost notes and distortion. Measure memory use before featuring it. |
| 8 | Show me what changed between drafts | What Changed? | Change a number, remove a clause and move a paragraph. Check each finding against both drafts. |
| 9 | Share a copy without private details | Redact | Check every page visually, then search and extract text from the saved file for seeded personal details. |
| 10 | Open | To be decided | Pick a task where the interactive app adds something a prompt alone cannot do. |

## First review • Text to Speech

Ask for a short voiceover in chat. The panel should open with the approved script ready to play. Pick a voice, edit one line, replay that line and save. On the web, paste the same script and follow the same steps.

- In Document, play saved chapters in order. Check each break for skipped or repeated text.
- Use a script with a name, a date, a price and a pause. Listen for pronunciation, pacing, clipped endings and unexpected silence. Automatic transcription only checks the words.
- Interrupt the first model download. Retry without losing the draft or voice. Try a host that cannot save files and check that the user has a working way out.
- Keep a short before and after recording, phone screenshot and embedded screenshot for review. Use synthetic inputs. Keep recordings and traces outside Git.

For each app record browser, device, host, input, expected result and actual result. Separate desktop Chrome, phone emulation, physical phone, simulated MCP, signed-in ChatGPT and signed-in Claude. Record unavailable features explicitly. See [browser QA](browser-qa.md) and [device QA](device-qa.md).
