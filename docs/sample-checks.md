# Check the built-in samples and exports

Record the browser, device, viewport and commit. Use a fresh tab for each tool. Remove Fillers & Pauses downloads about 580 MB the first time and Reframe Video about 23 MB. For the live site, compare the running release with [health](https://tooldrawer.app/health). In chat, record whether you tested a simulated host or a signed-in client.

## Check the saved files

| Start here | Check in the tool | Reopen the export |
| --- | --- | --- |
| [Text to Speech](https://tooldrawer.app/voice) | Press Play, pause on a word, then resume. Change the text and listen through the last sentence. | The WAV should contain the new script in the selected voice, including the end. |
| [Speech to Text](https://tooldrawer.app/transcribe) | Try a sample. Replay a phrase, edit it and copy the words. | Open the TXT in a text editor and compare it with the edited text and clipboard. |
| [Clean Up Audio](https://tooldrawer.app/clean-audio) | Compare Original and Cleaned at the same instant. Check that the first syllable survives. | Listen to the WAV. Check for speech, 48 kHz mono and the expected duration after any pause edits. |
| [Background Remover](https://tooldrawer.app/cutout) | Inspect the headphones against white and dark. Switch back to Transparent. | Put the PNG over a bright color. It should show through around the drawer. |
| [Image Upscaler](https://tooldrawer.app/upscale) | Try the sample and compare fine edges at 100%. | Open the PNG. Compare its pixel dimensions with the width and height shown before saving. |
| [Add Captions](https://tooldrawer.app/add-captions) | Play the podcast sample. Try all six styles, pick Mint in Highlight, then change “podcast” to “show” in Edit text. | Reopen the video. “Show” should appear in the first phrase. Check the pause after “closet” is clear, then watch the highlight on “studio” and listen to the end. |
| [Remove Fillers & Pauses](https://tooldrawer.app/edit-video) | In desktop Chrome, try the sample. Press Remove fillers, Shorten pauses, then Undo and Redo. Play across each cut. | Open the saved video. Both “ums” should be gone and the two-second pause shorter. Every other word should be whole. Compare its length with the one shown before saving, and check that picture and sound end together. |
| [Reframe Video](https://tooldrawer.app/reframe-video) | In desktop Chrome, try the sample. Play it through and check that the frame moves to the person who is talking. Select the second section, pick the person on the left, then Undo. Check that it follows the person on the right again. Try Split screen and Whole picture. | Open the saved video. It should be 9:16, as long as the original, with the framing you chose and picture and sound together. |

## Try a file of your own

Use [the two-command example](../README.md#in-the-terminal) to create a synthetic recording. Transcribe it in the browser. Check the seven words against the script. Changing one word and saving again should change the TXT without changing the original WAV.

Try a second input while the first is still loading. Only the latest result should appear. If a download fails, check that you can still reach the result.

See [browser QA](browser-qa.md) for automation and the [quality checklist](tool-quality.md) for the full review.
