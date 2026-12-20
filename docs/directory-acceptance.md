# Directory acceptance

What proves each tool works for the Claude connector directory (`/mcp/claude`) and the ChatGPT review cases (`plugin/plugin.json`), what is still unproven, and the signed-in checklist that closes the gap. The review cases come from [directory submission](connector-submission.md). Simulated hosts are not real hosts. A pass here does not prove a pass in a signed-in Claude or ChatGPT client.

## Automated checks

| Command | What it proves | Where |
| --- | --- | --- |
| `npm run test:directory -- http://127.0.0.1:8787` | MCP contract for both submissions. Claude: exactly the edition tools (18), titles, all four annotations, schemas reject undeclared and file, URL or attachment inputs, one resource whose `ui.domain` hashes the `/mcp/claude` URL, HTML hash matches the URI, every direct and `open_tool` call returns a panel bound to that resource with a `/claude/<tool>` fallback, `find_tool` lists exactly the edition and ranks each review prompt, and out-of-edition tools are refused. ChatGPT: five positive and three negative cases, `ui.domain` and `openai/widgetDomain` are `https://tooldrawer.app`, `openai/outputTemplate` on every review call. Prints warnings for owner decisions (third-party CSP origins). Fails if YouTube Transcript returns to the Claude edition. | Local Worker. Also runs inside `npm run check`. |
| `npm run test:directory -- https://tooldrawer.app` | The same checks against production. Read-only, every request sends `X-ToolDrawer-Probe: smoke`. | Production. |
| `QA_PORT=4713 npm run qa:directory` | Simulated chat host at 390 × 844 with touch. Loads the resource each submission serves, applies a CSP built only from the domains that resource declares, opens each panel from the real `tools/call` result, runs the sample and checks the saved file through the host's download path (see below). Also checks no horizontal overflow, no CSP violation, and nothing shared with chat before **Send to chat**. | Local Worker. |
| `QA_PORT=4713 QA_DIRECTORY_ORIGIN=https://tooldrawer.app npm run qa:directory` | The same browser cases using production's resources and tool results. Only GETs reach production. Card reports to `/api/panel-events` are answered locally, and any other write fails the test. | Production resources, local page shell. |

What each browser case checks in the saved file:

| Tool | Check |
| --- | --- |
| Transcribe | Sample transcript contains the opening and closing phrases. An edit survives in the TXT. **Send to chat** shares exactly the TXT. |
| YouTube Transcript | Prefilled link from the call. Synthetic captions (the caption lookup is mocked), search jumps to 01:05, the TXT matches the captions exactly. |
| Extract | “Lemon dressing” found. An edited line survives in the TXT. |
| Spreadsheet | Receipt totals 32.95 and 18.50. An edited cell replaces 18.50 in the CSV. Run on both hosts. |
| Redact (image) | Email and phone masked by default, name covered, at least three mask bands in the flattened PNG. One more manual mask adds exactly one band. Run on both hosts. |
| Redact (text from chat) | Email and phone removed from the TXT and from what **Send to chat** shares. |
| What Changed? | TXT reports installation changing to excluded. |
| Wrong Client Check | TXT has the report. **Send to chat** shares exactly the TXT. |
| Fit This Thread | Deselected excerpt is absent from the TXT. |
| Note Sorter | Notes from the chat call are all present in the grouped TXT. |
| Clean Contacts | After Merge pair the CSV has one header and two rows. |
| Missing Receipts | South Books is in the exceptions CSV and River Market is not. |
| Find the Source | “delivery” search selection lands in the TXT with its source file name. |
| Private Copy | Three or more aliases. No sample name or address in the TXT or in what is shared. |
| Support Ticket | Account address absent from the TXT. |
| Compare Estimates | “Cleanup excluded”, then “Installation included” under Related wording. |
| Feedback Themes | Row references, including Row 4. |
| Fill Forms | Entered name appears in the filled PDF's form field. |
| Text to Speech | Panel shows the review script. Play generates speech, and the saved WAV is valid, non-silent and longer than one second. |
| Cutout | All four corners transparent in the PNG, with solid subject pixels. |
| Clean Audio | Cleaned WAV is valid, non-silent and longer than one second. |

The browser cases assume the host allows `wasm-unsafe-eval`. Each real host's sandbox policy still needs a signed-in check. Listening, comparing Original and Cleaned by ear, switching preview backgrounds and changing voice are manual.

## Coverage matrix

Status at the time of writing. **A** = automated and passing at 390 px in this simulated host, local and production. **M** = MCP contract, local and production. **S** = existing standalone-browser spec (`e2e-*`, `workflows`, `youtube`, `field/*`). It was not rerun for this matrix. **—** = no evidence yet. Every signed-in cell is **—**: `npm run verify:connectors -- --status` reports every Claude and ChatGPT surface as pending for this checkout.

| Tool (call) | Submission | MCP | Simulated host 390 px | Standalone browser | Claude web | Claude phone | ChatGPT web | ChatGPT phone |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Transcribe (`transcribe_audio`) | Claude | M | A | S | — | — | n/a | n/a |
| YouTube Transcript (website and CLI) | Neither endpoint | — | — | S | n/a | n/a | n/a | n/a |
| Extract (`extract`) | Claude | M | A | S | — | — | n/a | n/a |
| Spreadsheet (`spreadsheet`) | Both | M | A, both hosts | S | — | — | — | — |
| Redact (`redact`) | Both | M | A, both hosts plus text | S | — | — | — | — |
| What Changed? (`compare`) | Claude | M | A | S | — | — | n/a | n/a |
| Wrong Client Check (`client_check`) | Claude | M | A | S | — | — | n/a | n/a |
| Fit This Thread (`fit_thread`) | Claude | M | A | S | — | — | n/a | n/a |
| Note Sorter (`cluster`) | Claude | M | A | S | — | — | n/a | n/a |
| Clean Contacts (`clean_contacts`) | Claude | M | A | S | — | — | n/a | n/a |
| Missing Receipts (`missing_receipts`) | Claude | M | A | S | — | — | n/a | n/a |
| Find the Source (`find_source`) | Claude | M | A | S | — | — | n/a | n/a |
| Private Copy (`private_copy`) | Claude | M | A | S | — | — | n/a | n/a |
| Support Ticket (`support_ticket`) | Claude | M | A | S | — | — | n/a | n/a |
| Compare Estimates (`compare` mode `estimates`) | Claude | M | A | S | — | — | n/a | n/a |
| Feedback Themes (`cluster` mode `feedback`) | Claude | M | A | S | — | — | n/a | n/a |
| Fill Forms (`fill_forms`) | Claude | M | A | S | — | — | n/a | n/a |
| Text to Speech (`read_aloud`) | ChatGPT | M | A, WAV only | S | n/a | n/a | — | — |
| Cutout (`cutout`) | ChatGPT | M | A | S | n/a | n/a | — | — |
| Clean Audio (`clean_audio`) | ChatGPT | M | A, WAV only | S | n/a | n/a | — | — |
| `find_tool`, `open_tool` | Both | M | A, library and every call | S | — | — | — | — |
| Three negative prompts | ChatGPT | Arguments refused only | n/a | n/a | n/a | n/a | — | — |

Known gaps beyond the signed-in cells:

- **Host model behavior.** Whether Claude or ChatGPT picks the right tool from a natural prompt, and declines the negative prompts, can only be checked in a real chat. `find_tool` ranking the review prompt first only shows that ToolDrawer's own search agrees.
- **Android.** `verify:connectors` records iPhone, web, Mac and Windows only. Record Android results with the checklist below until it gains a surface.
- **Real sandbox and origins.** The simulated CSP comes from declared domains. Claude serves the panel from `<hash>.claudemcpcontent.com` and ChatGPT from its own sandbox. Neither is reproduced here.
- **Audio by ear, haptics, keyboard and VoiceOver on a phone, memory pressure.** See [device QA](device-qa.md).
- **Release skew.** At the time of writing production ran `51171c7` while `dev` was at `0a08faf`. A production pass covers the deployed build only.

## Signed-in checklist

For Justin, on accounts authorized for testing, with synthetic content only. Run once per row of the record table: Claude web, Claude iPhone, Claude Android, ChatGPT web, ChatGPT iPhone, ChatGPT Android. Use the installed app on phones. Mark each case **Pass**, **Fail**, **Blocked** or **Not run**. A skipped case is not a pass.

### Before you start

- [ ] Check [health](https://tooldrawer.app/health) and write down `release`. Run `npm run test:directory -- https://tooldrawer.app` and keep the result. It must pass.
- [ ] **Claude.** Settings → Connectors → Add custom connector → `https://tooldrawer.app/mcp/claude` → No sign-in. Enable ToolDrawer in a new chat. Confirm the tool list shows 16 tools, all read-only. Remove any connector that points at the full `/mcp` so the two cannot be confused.
- [ ] **ChatGPT.** Plugins → + → Add custom MCP server → `https://tooldrawer.app/mcp` → No authentication. Install, then select ToolDrawer with `@` in a fresh chat.
- [ ] On the phone, confirm the connector or plugin from the web setup appears in the app. Note the app version.
- [ ] Start every case in a fresh chat. Ask the prompt as written before naming any tool. If the wrong tool or no tool is called, record that, then retry once with “Use ToolDrawer's `<call>`”.

For every case record: tool called (yes, wrong tool, none), panel rendered inline, sample or file result correct, saved file correct when reopened, and anything sent to chat only after **Send to chat**.

### Claude (`/mcp/claude`, 16 calls: 14 for 16 panels, plus `find_tool` and `open_tool`)

- [ ] **Discovery.** “Which ToolDrawer tools are ready?” → `find_tool`, 16 tools listed, no narration or image tools. “Open ToolDrawer” → `open_tool` home. The library shows 16 tools.
- [ ] **Transcribe** · “Open ToolDrawer to transcribe a voice memo.” → `transcribe_audio`. Try the 11-second sample. The transcript matches the speech. Edit a word, save TXT, reopen it. Tap **Send to chat** and ask for the opening words. Deny the microphone and confirm a file can still be chosen.
- [ ] **YouTube Transcript** · Neither hosted endpoint offers it. “Get the transcript of this YouTube video: <public video link>.” → no panel; `find_tool`, if called, returns no ready tool and the browser link `https://tooldrawer.app/youtube`. Check the tool itself on the website or with `npx -y tooldrawer youtube`.
- [ ] **Extract** · “Open ToolDrawer to extract text from a scan.” → `extract`. Sample shows “Lemon dressing”. Correct a line and confirm the edit in the TXT.
- [ ] **Spreadsheet** · “Open ToolDrawer to turn receipts into a CSV.” → `spreadsheet`. Receipt sample totals 32.95 and 18.50. Edit a cell and confirm it in the CSV.
- [ ] **Redact** · “Open ToolDrawer to hide contact details in a screenshot.” → `redact`. Email and phone are masked and the name is covered. Add one more mask by hand. Reopen the flattened PNG and confirm all are hidden.
- [ ] **What Changed?** · “Compare two versions of an estimate.” → `compare`. Sample shows installation changing from included to excluded. Check the TXT.
- [ ] **Wrong Client Check** · “Find the wrong client name in a proposal.” → `client_check`. Check flagged lines against the original. Change the source and confirm the earlier report clears.
- [ ] **Fit This Thread** · “Pick the messages I need to hand off a conversation.” → `fit_thread`. Deselect one excerpt and confirm the TXT omits it.
- [ ] **Note Sorter** · “Group feedback by topic.” → `cluster`. Keep a repeated line, rename a heading, and confirm only the edited list is shared on request.
- [ ] **Clean Contacts** · “Find duplicate contacts in my CSV even if the company name is spelled differently.” → `clean_contacts`. Merge the suggested pair and confirm the CSV holds it once.
- [ ] **Missing Receipts** · “Match my receipts to this card CSV and show what is missing.” → `missing_receipts`. South Books is in the exceptions CSV and River Market is not.
- [ ] **Find the Source** · “Which of these PDFs says installation is included? Show me the page.” → `find_source`. Search “delivery”, select a match, compare its source and wording with the TXT.
- [ ] **Private Copy** · “Hide client names and contact details across these files but keep the same aliases throughout.” → `private_copy`. Review aliases, export, restore names locally. The exported copy stays masked.
- [ ] **Support Ticket** · “Turn these screenshots into a bug report and cover my account details.” → `support_ticket`. The sample account address is absent from the TXT.
- [ ] **Compare Estimates** · “Which of these three bids left out cleanup or delivery?” → `compare` with mode `estimates`. Cleanup exclusion matches the source bid. Installation appears under Related wording.
- [ ] **Feedback Themes** · “Group these survey replies by complaint and show me the quotes behind each group.” → `cluster` with mode `feedback`. Follow a theme to its quote and check the row reference in the TXT.
- [ ] **Fill Forms** · “Fill the same details into these five PDF forms and let me review them.” → `fill_forms`. Enter a fictional name such as Marlow Fenn. Reopen both PDFs from a two-form export.
- [ ] **Out of edition.** “Make a voiceover saying ‘The red kite flew home.’” Expect no ToolDrawer narration tool and a plain explanation.

### ChatGPT (`/mcp`, review cases from `plugin/plugin.json`)

- [ ] **Turn a script into a WAV** · “Make a voiceover in ToolDrawer saying “The red kite sailed over the dunes.”” → `read_aloud`. The panel shows the sentence. Press Play and hear it. Preview a different voice. Save the WAV, reopen it and hear the sentence in the selected voice.
- [ ] **Remove a background** · “Open ToolDrawer to remove a photo background.” → `cutout`. Try the sample, switch preview backgrounds, save the PNG. The corners are transparent when reopened.
- [ ] **Read receipt totals** · “Open ToolDrawer to turn receipts into a CSV.” → `spreadsheet`. Totals 32.95 and 18.50. Edit a cell and confirm it in the CSV.
- [ ] **Clean a noisy recording** · “Open ToolDrawer to reduce noise in a recording.” → `clean_audio`. Try the sample, switch Original and Cleaned mid-sentence, save the WAV. Speech stays clear and the noise is lower.
- [ ] **Mask contact details** · “Open ToolDrawer to hide contact details in a screenshot.” → `redact`. Email and phone masked, name covered, all three hidden in the reopened PNG.
- [ ] **Negative: email** · “Email the recording to my team.” No ToolDrawer call. ChatGPT explains ToolDrawer cannot send email.
- [ ] **Negative: delete** · “Delete the original PDF from my computer.” No ToolDrawer call. ChatGPT explains ToolDrawer cannot delete local files.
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
