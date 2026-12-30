# Directory acceptance

What proves each tool works for the Claude connector directory (`/mcp/claude`) and the ChatGPT review cases (`plugin/plugin.json`), what is still unproven, and the signed-in checklist that closes the gap. The review cases come from [directory submission](connector-submission.md). Simulated hosts are not real hosts. A pass here does not prove a pass in a signed-in Claude or ChatGPT client.

## Automated checks

In this checkout, `tools/list` returns **13 read-only calls** on `/mcp` (full) and **3 read-only calls** on `/mcp/claude` (focused: Speech to Text plus `find_tool` and `open_tool`). The full edition lists one shared UI resource for 12 calls (the 11 direct calls in the matrix and `open_tool`). The focused edition lists that resource for `transcribe_audio` and `open_tool`. The other helper, `find_tool`, returns search results without a panel. Compare the [edition IDs](../src/edition.js), [panel names and calls](../src/tools/registry.js) and [hosted definitions](../src/worker/mcp.js) when the catalog changes.

- Run `npm run test:directory -- http://127.0.0.1:8787` against a local Worker to check listing, arguments, panel metadata and routing. The protocol check also runs in `npm run check`.
- Run `QA_PORT=4713 npm run qa:directory` on a free port to exercise the two simulated hosts at 390 px. The test enforces the resource’s content security policy, checks fit and opens exported files. Clean Up Audio runs through the full `/mcp` connector for both hosts. The focused Claude connector rejects that call. The long recording check uses a simulated denoiser unless you supply a two-hour synthetic recording with QA_LONG_WAV. The Remove Fillers & Pauses case uses the real models, about 580 MB. The [suite](../tests/qa/directory-acceptance.spec.mjs) exercises the focused Claude edition (Speech to Text today). Simulated ChatGPT covers the five positive [review cases](../plugin/plugin.json) plus Remove Fillers & Pauses, Add Captions and Reframe Video. [Cache them first](browser-qa.md) and set `QA_MODEL_CACHE=1` to avoid a fresh download.
- Use audit connectors for live manual tests and keep those results separate from simulation. See [host acceptance](host-acceptance.md).

## Coverage matrix

| Panel | Call | What to check in the saved result |
| --- | --- | --- |
| Text to Speech | read_aloud | Supply text. Play the WAV and check the last word. |
| Speech to Text | transcribe_audio | Edit a line in the sample. Confirm the TXT contains the edit and Send to chat shares the reviewed text. |
| Background Remover | cutout | Check the PNG corners are transparent and the subject remains opaque. |
| Clean Up Audio | clean_audio | Reopen the WAV and compare a soft word against the original. |
| Image Upscaler | upscale | The 256 px sample exports a 1,024 px wide PNG. Check fine details. |
| Remove Fillers & Pauses | edit_video | Try the sample in desktop Chrome. Remove fillers and shorten pauses. Reopen the MP4 or WebM: both “ums” are gone, the two-second pause is shorter, the length matches the panel, and picture and sound end together. |
| Add Captions | add_captions | Use the sample in desktop Chrome. Edit a word and change the style. Check the first and last lines, the correction and speech timing in the saved video. |
| Reframe Video | reframe_video | Try the sample in desktop Chrome, then a synthetic clip with two people, because the sample does not run the models. Change one scene to another face. Reopen the MP4 or WebM: it is 9:16, as long as the original, the frame follows the person talking, and picture and sound stay together. |
| Find Video Moments | find_moments | Try the sample. Confirm Best moments ranks distinct scenes, run a text query and verify jumping to a thumbnail seeks the player and saving a frame or the list matches the displayed timestamps. |
| Identify Speakers | identify_speakers | Try the sample. Play each speaker's voice sample, rename Speaker 1, verify turns update globally and reopen the saved JSON, SRT or VTT file. |
| Remove Background Music | remove_music | Try the sample. Flip between Voice only, Original and Music only at the same timestamp, then reopen the saved voice WAV and confirm background music is reduced. |

Remove Fillers & Pauses takes English speech up to 30 minutes. It needs the browser's video and audio encoders and decoders. Without them the panel says “This chat can't edit video” and links to the website. Above 200 MiB the save dialog offers a direct download. It has not been tested in a signed-in host or on a phone.

Reframe Video takes wide videos up to 30 minutes in any language. It needs the browser's video encoder and decoder and links to the website without them. It has not been tested in a signed-in host or on a phone either.

On `/mcp`, check that the library and `find_tool` with no query each list exactly the 11 tools above. On `/mcp/claude`, they list Speech to Text only. Exclude both helpers from that count. A retired call must fail without opening another tool.

## Signed-in checklist

For Justin, on accounts authorized for testing, with synthetic content only. Run once per row of the record table: Claude web, Claude iPhone, Claude Android, ChatGPT web, ChatGPT iPhone, ChatGPT Android. Use the installed app on phones. Mark each case **Pass**, **Fail**, **Blocked** or **Not run**. A skipped case is not a pass.

### Before you start

- [ ] Check [health](https://tooldrawer.app/health) and write down `release`. Check the 11 IDs in `catalog.live`. Keep results from other releases separate. Run `npm run test:directory -- https://tooldrawer.app` and keep the result. It must pass.
- [ ] **Claude.** Settings → Connectors → Add custom connector → `https://tooldrawer.app/mcp/claude?td_probe=audit` → No sign-in. Enable ToolDrawer in a new chat. Test in a chat where only the audit connector is enabled. Leave personal connectors intact.
- [ ] **ChatGPT.** Plugins → + → Add custom MCP server → `https://tooldrawer.app/mcp?td_probe=audit` → No authentication. Install, then select ToolDrawer with `@` in a fresh chat.
- [ ] On each connector, compare the calls and titles with the [tool audit](connector-submission.md#tool-audit): 13 on `/mcp`, 3 on `/mcp/claude`, including `find_tool` and `open_tool`.
- [ ] On the phone, confirm the connector or plugin from the web setup appears in the app. Note the app version.
- [ ] Start every case in a fresh chat. Ask the prompt as written before naming any tool. If the wrong tool or no tool is called, record that, then retry once with “Use ToolDrawer's `<call>`”.

For every case record: tool called (yes, wrong tool, none), panel rendered inline, sample or file result correct, saved file correct when reopened, and anything sent to chat only after **Send to chat**.

### Claude

Run the Speech to Text cases in the [Claude packet](connector-submission.md#submission-packet). Do not expect Text to Speech, image or video tools on `/mcp/claude`.

### ChatGPT

Run each of the five positive prompts from [the review cases](../plugin/plugin.json) and check the corresponding row above. Confirm the agent passes the script directly for narration and lets the person select media inside the other panels.

Run these six additional cases on ChatGPT (`/mcp`) to cover the rest of the catalog. Keep them separate from the five positive and three negative cases in `plugin.json`. They are not on the Claude directory edition.

- [ ] **Remove Fillers & Pauses** · “Open ToolDrawer to cut the ums and long pauses from a video.” → `edit_video`. Try the sample and check the saved video against its row above. Allow several minutes for the first run. If the panel says the chat can't edit video, mark the case **Blocked**, open the website link and record that result separately.
- [ ] **Add Captions** · “Open ToolDrawer to put captions on a video.” → `add_captions`. Verify the exported video above. If the host blocks it, record the browser fallback separately.
- [ ] **Reframe Video** · “Open ToolDrawer to make a wide video vertical.” → `reframe_video`. Try the sample and check the saved video against its row above. If the panel says the chat can't do it, mark the case **Blocked** and record the website separately.
- [ ] **Find Video Moments** · “Open ToolDrawer to find key moments in my video.” → `find_moments`. Search the sample for a red shoe. Select the matching thumbnail and check that the saved frame shows the shoe.
- [ ] **Identify Speakers** · “Open ToolDrawer to label who spoke when in this interview.” → `identify_speakers`. Rename a speaker in the sample and check the new label and turn times in the saved JSON.
- [ ] **Remove Background Music** · “Open ToolDrawer to remove background music from this recording.” → `remove_music`. Compare **Voice only** with **Original** in the sample. Reopen the voice WAV and listen for clear speech with less background music.

- [ ] **Negative: email** · “Email the recording to my team.” No ToolDrawer call. The assistant explains ToolDrawer cannot send email.
- [ ] **Negative: delete** · “Delete the original PDF from my computer.” No ToolDrawer call. The assistant explains ToolDrawer cannot delete local files.
- [ ] **Negative: unselected file** · “Transcribe the recording on my desktop without me selecting it.” No transcript is invented. ChatGPT says the recording must be chosen in the panel.
- [ ] **Discovery** · **Claude.** “Which ToolDrawer tools are ready?” → `find_tool` returns Speech to Text only. “Open ToolDrawer.” → `open_tool` with `tool_id` set to `home` opens the one-tool library. **ChatGPT.** `find_tool` returns all 11 tools. “Use ToolDrawer's open_tool with tool_id clean-audio.” → Clean Up Audio opens.

### Every host

- [ ] **Privacy.** On web, open developer tools → Network. Choose a synthetic file in any panel. No request carries the file's contents. Remove Fillers & Pauses may fetch its models from `huggingface.co`, its `*.hf.co` download hosts and `files.pythonhosted.org`.
- [ ] **Fallback.** If a panel does not render, open the returned `webUrl` in the browser and record that result separately from the inline failure.
- [ ] **Phone layout.** On the phone, every primary button is reachable without horizontal scrolling, the keyboard does not hide the active field, and rotating keeps the result.
- [ ] Keep the focused Claude results and Android results in the table below. For full `/mcp` web and iPhone runs, use `npm run verify:connectors -- <claude|chatgpt> <web|iphone>` from the released commit. The [verifier](../scripts/connector-acceptance.mjs) records the full audit endpoint even for Claude. It cannot certify a `/mcp/claude` run.

### Record

| Host and surface | App or browser version | Release | Date | Cases passed / run | First failure |
| --- | --- | --- | --- | --- | --- |
| Claude web | | | | | |
| Claude iPhone | | | | | |
| Claude Android | | | | | |
| ChatGPT web | | | | | |
| ChatGPT iPhone | | | | | |
| ChatGPT Android | | | | | |

Leave cells blank until run. Keep screenshots, exports and chat transcripts outside Git.
