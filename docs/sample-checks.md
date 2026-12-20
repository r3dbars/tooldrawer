# Check the built-in samples and exports

Use the [browser QA setup](browser-qa.md). Record the tested commit, browser and viewport. For production, compare the release and live catalog from `/health` before and after the sweep. Record simulated chat and signed-in client results separately.

The December 12, 2026 audit of `live-20261212-fb0dc6e` covered 38 tools and 40 sample exports, including the three Text to Speech scripts. The checklist below covers those fixtures. Include any additional tools in the target catalog. Use [the visual tests](../tests/qa/visual.spec.mjs) for Attention, Charts, Whiteboard, Grab and Takes.

On December 17, 2026 the [tool registry](../src/tools/registry.js) listed 44 tools. The table below covers 38. YouTube Transcript has no row yet. Its browser checks are in [youtube.spec.mjs](../tests/qa/youtube.spec.mjs). When you add a tool, add a row that names its sample and what to check in the saved file.

## Reproduce the three audit findings

These checks run in the standard browser suite. To run just the three regressions against the local Worker with real models, use the following command.

```sh
npm run qa -- workflows.spec.mjs compact.spec.mjs --grep 'workflow (handwriting|find-sound)$|client-check exports complete'
```

- **Read Handwriting** — Choose Try a sample, leave the crop at full height, select Read line and save TXT. Compare the text with “Bread and butter”. The audited build returned “Bread-conditioned”, which passed the minimum-length check.
- **Find a Sound** — At 320 × 690, run the sample, select the first match and export a WAV. Verify that every label fits inside its button. The labels at seconds 0, 1 and 3 ran into the following row even though the page width fit the viewport.
- **Wrong Client Check** — After the Northwind example, try the [three-line proposal](../tests/qa/compact.spec.mjs) with Acme Robotics as the intended client. Keep the recipient line and flag Globex Corporation by its full name. The audited build flagged “me Rob” and shortened the other name to “Corporation”.

## Check the saved files

Run each sample, complete the review or edit, then reopen its export. For editable tools, change one input and verify the next export reflects the change. Keep downloads, screenshots, traces and generated reports local.

| Tool | Check |
| --- | --- |
| Text to Speech | Play Draft check, Pitch and Story. Export three distinct, non-silent WAVs and compare each with playback. |
| Transcribe | Compare the 11-second sample with the displayed transcript and saved TXT, including the closing words. |
| Redact | Draw a mask, undo and redraw it. Verify the saved PNG has opaque pixels over the selection. |
| Clean Audio | Switch between the original and cleaned recording, then decode the saved WAV and check its duration and signal. |
| Cutout | Reveal the original, switch backgrounds and verify the transparent PNG contains both subject and background pixels. |
| Extract | Check the lemon dressing recipe. Edit it and verify the copied and saved text match. |
| Spreadsheet | Check totals 32.95 and 18.50. Edit a cell with quotes and commas and reopen the CSV. |
| Caption | Compare both timed cues with the red kite story. Edit a cue and check the SRT and VTT. |
| Audiobook | Change narrators, play a chapter and verify the chapters join in reading order. |
| Clip | Find “red kite”, adjust the trim and compare the saved WAV with the matching source interval. |
| Trace | Inspect the PNG and PDF outlines. Check whether maximum Detail and Ink darken a plain white background. |
| Erase | Mark a distracting object, undo, redraw and erase. Compare the saved image with the original outside the brush area. |
| What Changed? | Verify the exported review shows Installation moving from Included to Excluded. |
| Wrong Client Check | Verify the report retains Northwind Studio as recipient and identifies Contoso Ltd. Repeat with the custom proposal above. |
| Fit This Thread | Deselect the poster request. Keep the May 16 correction in the TXT. |
| Dumpling Double | Decode the 256 × 256 GIF and check that all 24 frames play. |
| Photo Upscaler | Check the 256 × 171 image becomes 768 × 513 and inspect edges at full size. |
| Note Sorter | Verify all nine notes survive grouping. Edit a heading and check the TXT. |
| Find the Source | Search for installation and verify the exported passage includes the North file reference. |
| Private Copy | Review the aliases, save TXT and restore the original name and repeated email locally. |
| Clip the Proof | Choose a passage and listen for context on both sides of the quote. |
| Missing Receipts | Verify only South Books appears as missing in the exceptions CSV. |
| Blur Faces | Switch Solid to Blur, review again and inspect the covered face in the saved PNG. |
| Support Ticket | Build and review the report. Verify error 409 survives and the sample email is masked. |
| Compare Estimates | Check installation, delivery and the cleanup exclusion in the TXT after Related wording. |
| Who Said What | Check transcript timing and edit a speaker label. Use a separate two-voice fixture to assess separation. |
| Product Photos | Inspect the centered subject and white corners in the 1200 × 1200 PNG. |
| Searchable PDF | Open the exported PDF and select “lemon” in its text layer. |
| Bleep Audio | Mark “kite”. Check the tone and mute variants preserve the recording length. |
| Clean Contacts | Merge the suggested pair. Check Alex Kim retains Dover and Rowan Hill stays separate. |
| Feedback Themes | Verify the four responses keep their row numbers and group under delivery and price. |
| Translate Subtitles | Verify both English cues and compare start and end times with the Spanish source. |
| Edit by Words | Remove “kite” and compare the shorter WAV with the preview. |
| Fill Forms | Enter River, check the destination and reopen the PDF to verify the Guest name field. |
| Find a Screenshot | Search for lemon and verify the TXT includes the recipe and source image name. |
| Read Handwriting | Compare the displayed line and exported TXT with the original image. |
| Listening Queue | Check both chapters are ordered correctly and listen to each export separately. |
| Find a Sound | Select a one-second match, decode the WAV and inspect the narrow layout above. |
| 3D Photo Pop | Run the Forest Dog sample (or switch to Lantern Alley, Café Balcony or Coastal Scooter), verify the 3D mesh tilts cleanly without edge tearing, switch to Portrait blur and tap to refocus, and reopen the saved PNG (and 3D clip when supported). |
| Split Any Song | Run the Amazing Grace jazz vocal sample, toggle Karaoke and Vocals only while playing, and decode the saved Karaoke and Drums stereo 44.1 kHz WAVs. |
