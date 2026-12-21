# Directory acceptance

What proves each tool works for the Claude connector directory (`/mcp/claude`) and the ChatGPT review cases (`plugin/plugin.json`), what is still unproven, and the signed-in checklist that closes the gap. The review cases come from [directory submission](connector-submission.md). Simulated hosts are not real hosts. A pass here does not prove a pass in a signed-in Claude or ChatGPT client.

## Automated checks

`/mcp` exposes five panels and two routing calls. `/mcp/claude` exposes Speech to Text and the same two routing calls. Check the names against [the edition](../src/edition.js) and the [review prompts](../plugin/plugin.json) whenever either changes.

- Run `npm run test:directory -- http://127.0.0.1:8787` against a local Worker to check listing, arguments, panel metadata and routing. The protocol check also runs in `npm run check`.
- Run `QA_PORT=4713 npm run qa:directory` on a free port to exercise the two simulated hosts at 390 px. The test enforces the resource’s content security policy, checks fit and opens exported files. Its long recording check uses a simulated denoiser unless you supply a two-hour synthetic recording with QA_LONG_WAV.
- Use audit connectors for live manual tests and keep those results separate from simulation. See [host acceptance](host-acceptance.md).

## Coverage matrix

| Panel | Call | What to check in the saved result |
| --- | --- | --- |
| Text to Speech | read_aloud | Supply text. Play the WAV and check the last word. |
| Speech to Text | transcribe_audio | Edit a line in the sample. Confirm the TXT contains the edit and Send to chat shares the reviewed text. |
| Background Remover | cutout | Check the PNG corners are transparent and the subject remains opaque. |
| Clean Up Audio | clean_audio | Reopen the WAV and compare a soft word against the original. |
| Image Upscaler | upscale | The 256 px sample exports a 768 px wide PNG. Check fine details. |

On `/mcp` the library lists exactly these five tools. On `/mcp/claude` it lists only Speech to Text, and the other four calls are rejected. Check find_tool and open_tool separately. A retired call must fail without opening another tool.

## Signed-in checklist

For Justin, on accounts authorized for testing, with synthetic content only. Run once per row of the record table: Claude web, Claude iPhone, Claude Android, ChatGPT web, ChatGPT iPhone, ChatGPT Android. Use the installed app on phones. Mark each case **Pass**, **Fail**, **Blocked** or **Not run**. A skipped case is not a pass.

### Before you start

- [ ] Check [health](https://tooldrawer.app/health) and write down `release`. Run `npm run test:directory -- https://tooldrawer.app` and keep the result. It must pass.
- [ ] **Claude.** Settings → Connectors → Add custom connector → `https://tooldrawer.app/mcp/claude?td_probe=audit` → No sign-in. Enable ToolDrawer in a new chat. Confirm the tool list shows `transcribe_audio`, `find_tool` and `open_tool`, all read-only. Remove any connector that points at the full `/mcp` so the two cannot be confused.
- [ ] **ChatGPT.** Plugins → + → Add custom MCP server → `https://tooldrawer.app/mcp?td_probe=audit` → No authentication. Install, then select ToolDrawer with `@` in a fresh chat.
- [ ] On the phone, confirm the connector or plugin from the web setup appears in the app. Note the app version.
- [ ] Start every case in a fresh chat. Ask the prompt as written before naming any tool. If the wrong tool or no tool is called, record that, then retry once with “Use ToolDrawer's `<call>`”.

For every case record: tool called (yes, wrong tool, none), panel rendered inline, sample or file result correct, saved file correct when reopened, and anything sent to chat only after **Send to chat**.

### Claude and ChatGPT

In Claude, run the [connector test](connector-submission.md#1-custom-connector-test). In ChatGPT, run each of the five positive prompts from [the review cases](../plugin/plugin.json) and check the corresponding row above. Confirm the agent passes the script directly for narration and lets the person select media inside the other panels.

- [ ] **Negative: email** · “Email the recording to my team.” No ToolDrawer call. The assistant explains ToolDrawer cannot send email.
- [ ] **Negative: delete** · “Delete the original PDF from my computer.” No ToolDrawer call. The assistant explains ToolDrawer cannot delete local files.
- [ ] **Negative: unselected file** · “Transcribe the recording on my desktop without me selecting it.” No transcript is invented. ChatGPT says the recording must be chosen in the panel.
- [ ] **Discovery** · “Which ToolDrawer tools are ready?” → `find_tool`. “Use ToolDrawer's open_tool with tool_id clean-audio.” → Clean Audio opens.

### Every host

- [ ] **Privacy.** On web, open developer tools → Network. Choose a synthetic file in any panel. No request carries the file's contents.
- [ ] **Fallback.** If a panel does not render, open the returned `webUrl` in the browser and record that result separately from the inline failure.
- [ ] **Phone layout.** On the phone, every primary button is reachable without horizontal scrolling, the keyboard does not hide the active field, and rotating keeps the result.
- [ ] Record the web and iPhone results with `npm run verify:connectors -- <claude|chatgpt> <web|iphone>` from the released commit. Keep Android results in the table below until the tool records Android.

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
