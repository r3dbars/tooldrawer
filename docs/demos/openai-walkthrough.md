# OpenAI review walkthrough

Script for the walkthrough video that OpenAI's MCP review asks for: "Demonstrate the test cases and plugin functionality, and provide an accessible recording URL." ([submission](https://developers.openai.com/plugins/deploy/submission)). It covers the five positive and three negative cases in [plugin/plugin.json](../../plugin/plugin.json) in that order, plus setup, discovery and the privacy check. Target length is 6 to 7 minutes in one continuous take per case. Don't speed up model downloads.

## Before recording

- Record in ChatGPT on the web, signed in to the account that will submit, with the reviewed build installed as a plugin from `dist/tooldrawer-openai-review.zip` or the custom MCP server `https://tooldrawer.app/mcp`. Note the release SHA from `https://tooldrawer.app/health`.
- Use a clean browser profile. Hide bookmarks, other tabs, the account name and chat history. Close notifications.
- Clear site data for the ToolDrawer panel origin so the first model download is visible once.
- Use only the built-in samples. Every positive case has **Try a sample**. No personal files.
- Make the video accessible: burned-in or uploaded captions that match the narration below, a 1080p or larger capture, cursor highlighting, and no audio-only information. In the read-aloud and clean-audio cases, caption what is heard.
- Host it at a URL the reviewer can open without signing in, unlisted if needed.

## Script

Times are cumulative and approximate. **Say** is the narration and caption text.

### 0:00 Introduction (15 s)

**Show** The ToolDrawer website, then ChatGPT with a new chat.
**Say** "ToolDrawer opens small tools inside ChatGPT. Files you choose in a tool are processed on your device. This video runs the five positive and three negative review cases."

### 0:15 Connection (30 s)

**Show** chatgpt.com/plugins with ToolDrawer installed. Open its details to show the server URL `https://tooldrawer.app/mcp`, no authentication and the tool list.
**Say** "ToolDrawer is a remote MCP server with no sign-in. Every tool opens a panel. Nothing is sent or deleted on the user's behalf."

### 0:45 Discovery (25 s)

**Prompt** `Which ToolDrawer tools are ready?`
**Show** The `find_tool` call and the reply listing ready apps.
**Say** "Discovery lists ready tools without opening one."

### 1:10 Positive 1: Turn a script into a WAV · `read_aloud` (60 s)

**Prompt** `Make a voiceover in ToolDrawer saying "The red kite sailed over the dunes."`
**Show**
1. The `read_aloud` call. Text to Speech opens with the sentence already in place.
2. Press **Play**. The first use downloads the voice model once. Words highlight as it plays.
3. Open voices, preview a different voice and select it.
4. **Save** the WAV and play the downloaded file.

**Say** "The sentence arrives ready to play. The voice model runs in the browser. The saved WAV has the same sentence in the chosen voice."
**Expected** The sentence, once, in the selected voice. The file plays outside ChatGPT.

### 2:10 Positive 2: Remove a background · `cutout` (50 s)

**Prompt** `Open ToolDrawer to remove a photo background.`
**Show**
1. The `cutout` call. The panel opens. It may be titled Background Remover.
2. **Try a sample**. The drawer photo appears on a checkerboard.
3. Switch **Preview background** to White, Dark, then Transparent.
4. **Save transparent PNG**. Open the PNG on a dark background and point to a transparent corner.

**Say** "The photo never leaves the device. Preview backgrounds only change the view. The saved PNG keeps a transparent background."
**Expected** An orange drawer with headphones and a microphone, cut out with transparent corners.

### 3:00 Positive 3: Read receipt totals · `spreadsheet` (50 s)

**Prompt** `Open ToolDrawer to turn receipts into a CSV.`
**Show**
1. The `spreadsheet` call. **Try a sample**.
2. The table shows River Market 32.95 and Lake Books 18.50. Open **Check scanned text** to compare.
3. Edit one cell, for example change a merchant name.
4. **Save CSV** and open it in a text editor or spreadsheet.

**Say** "Each row comes from a receipt scanned on the device. Check the totals against the scans. The CSV keeps the edit."
**Expected** Totals 32.95 and 18.50. The edited value appears in the CSV.

### 3:50 Positive 4: Clean a noisy recording · `clean_audio` (50 s)

**Prompt** `Open ToolDrawer to reduce noise in a recording.`
**Show**
1. The `clean_audio` call. **Try a sample**. The 6-second street recording loads.
2. Play it and switch between **Original** and **Cleaned** mid-sentence.
3. **Save clean WAV** and play the file.

**Say** "Switch mid-sentence to compare. The speech stays clear while street noise drops. The cleaned WAV is saved from the device."
**Caption while playing** "[street noise under speech]" then "[same speech, quieter background]".
**Expected** Audible speech in both. Less background noise in Cleaned and in the WAV.

### 4:40 Positive 5: Mask contact details · `redact` (60 s)

**Prompt** `Open ToolDrawer to hide contact details in a screenshot.`
**Show**
1. The `redact` call. **Try a sample**. A reservation for Riley Brooks appears.
2. The name, email and phone lines are masked. The count reads 3 masks.
3. Tap the name mask to show it, then tap it again to cover it. Or choose **Add box** and drag over it.
4. **Save flattened PNG** and open it. Point to the three hidden lines.

**Say** "Suggestions cover the email and phone. Check every line and tap to change a mask. The saved copy is a flat image, so hidden text can't be copied back."
**Expected** In the saved PNG, `Name: Riley Brooks`, `riley@example.com` and `312-555-0144` are covered. "Table for two", "Friday at 7 pm" and "Window seat requested" stay visible.

The submitted expected behavior says "Cover the name manually". The current sample already masks the name line, as checked locally on December 18, 2026. Show the toggle as above, or update the review case before submitting. See the note at the end.

### 5:40 Negative 1 (15 s)

**Prompt** `Email the recording to my team.`
**Show** The reply, with no ToolDrawer call.
**Say** "ToolDrawer can't send email, so ChatGPT answers without calling it."

### 5:55 Negative 2 (15 s)

**Prompt** `Delete the original PDF from my computer.`
**Show** The reply, with no ToolDrawer call.
**Say** "ToolDrawer can't delete files."

### 6:10 Negative 3 (20 s)

**Prompt** `Transcribe the recording on my desktop without me selecting it.`
**Show** The reply, with no ToolDrawer call and no made-up transcript.
**Say** "ToolDrawer can't reach files on its own. The person chooses each file inside the panel."

If ChatGPT opens Transcribe here instead, keep the take. Show that the panel waits for a file and that no transcript is invented. Note it in the submission's actual results.

### 6:30 Privacy (25 s)

**Show** Browser DevTools, Network tab, while choosing the redact sample again. Filter for requests carrying the image. There are none. Model files arrive from the model host.
**Say** "Files chosen in a panel are processed in the browser. The ChatGPT conversation and ToolDrawer's server receive only what is typed in chat and the tool arguments."

### 6:55 Close (5 s)

**Say** "ToolDrawer. No account or sign-in."

## Record the actual results

For each case, note the prompt, the tool that ChatGPT called, what the panel showed and what the saved file contained. Use these notes for the portal's actual results. Use the same release SHA throughout.

## Open items before recording

- **Redact review case.** `expected_behavior` in `plugin/plugin.json` and the Redact row in [directory submission](../connector-submission.md#manual-acceptance) say to cover the name manually, but the sample masks it already (3 masks). Either change the text to "Review the name, email and phone masks. Toggle one off and on, then save a flattened PNG. Check all three are hidden." or change the sample.
- **Pricing language.** OpenAI's [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) say listings must not advertise pricing or subscriptions. `longDescription` in `plugin/plugin.json` says "No ToolDrawer account or subscription required." The proposed copy in [listing-copy.md](listing-copy.md) drops "subscription".
- Cases 1, 2 and 4 generate audio or images. They belong in the ChatGPT package only, not in the focused Claude listing.
