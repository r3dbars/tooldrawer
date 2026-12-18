# ToolDrawer directory submission

Official guidance checked December 18, 2026. Hosted acceptance and publication remain unverified. Nothing has been submitted. Registry, npm, GitHub and community listings are in [distribution](distribution.md).

## Listing copy

This is the full listing, used for ChatGPT. Claude gets [a focused listing](#claude-listing-copy) without narration or image tools.

**ToolDrawer** · Productivity

**Short description** · Voiceovers and photo edits

Turn a script into a downloadable voiceover, reduce background noise in a recording or save a product photo as a transparent PNG. No ToolDrawer account or subscription required.

Choose files inside ToolDrawer to process them on your device. Models download on first use. Your chat provider receives what you put in chat. ToolDrawer’s remote server receives tool arguments, including text sent for narration. Where available, **Send to chat** shares results with your assistant.

**Connection** · `https://tooldrawer.app/mcp` · Streamable HTTP · No ToolDrawer account, API key or sign-in

[Website](https://tooldrawer.app/) · [Guide](https://tooldrawer.app/docs) · [Support](https://tooldrawer.app/support) · hello@tooldrawer.app · [Privacy](https://tooldrawer.app/privacy) · [Terms](https://tooldrawer.app/terms)

## Two connector URLs

How tools are exposed, the snapshot and the panel budget are in [adding a tool to MCP](mcp-tools.md).


Use `https://tooldrawer.app/mcp` for the full package. Use `https://tooldrawer.app/mcp/claude` for the focused Claude submission. The focused server limits its schema, calls, search, interactive library and browser fallback to the document tools and Transcribe in [the allowlist](../src/edition.js). It shares the application code. The other tools remain available through the separate full service. Both endpoints are anonymous. Neither is a directory listing.

Ask “Open ToolDrawer” to exercise `open_tool` with `tool_id` set to `home`. Star a tool, open it, try the sample, select the ToolDrawer logo and inspect Recent. Under Device & privacy, verify the diagnostic summary excludes names, content and URLs. Check support mail delivery from a different sender. Forwarding alone does not configure replies from the support address.

## Sharing before directory approval

Send [ChatGPT setup](https://tooldrawer.app/#add-chatgpt) or [Claude setup](https://tooldrawer.app/#add-claude). Claude supports a [prefilled connector form](https://claude.com/docs/connectors/building/directory-vs-custom). In ChatGPT, use the [web setup flow](https://developers.openai.com/api/docs/guides/custom-mcp-server). A personal plugin URL is private. [Workspace sharing and ZIP imports](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt) have different limits. A ZIP import makes a separate copy. Only replace a setup link with a public listing after publication and a successful install from an unrelated account. To switch, set the listing URL in `DIRECTORY_LISTINGS` in [src/connectors.js](../src/connectors.js). See [demos and onboarding](demos/README.md#switching-to-directory-links), which also holds the storyboards, the OpenAI walkthrough script and proposed listing copy.

Check each step separately. A plugin mention confirms selection. An `open_tool` call confirms that the chat can invoke the server. Search and tool cards confirm that the host rendered the returned panel. A playable export confirms local processing. If the call is missing, check install status, server settings and the tool list. If the panel opens but the model fails to load, check runtime and model downloads before asking the recipient to reinstall.

## Manual acceptance

After a web release, check both anonymous endpoints with `node tests/mcp-smoke.mjs https://tooldrawer.app`. Then run `npm run test:directory -- https://tooldrawer.app` and follow the [directory acceptance checklist](directory-acceptance.md#signed-in-checklist). Use the [signed-in checks](host-acceptance.md#signed-in-checks) for Claude, ChatGPT and Grok Bot on each target. Run `npm run verify:connectors -- --status` from the released commit to review results. A website release tag covers health and MCP smoke checks only.

For OpenAI submission, set `OPENAI_APPS_CHALLENGE` in the local environment to the current portal value and run `npm run verify:connectors -- --challenge`. This read-only check requires a matching plain-text 200. Keep the value out of logs and Git.

1. Check [health](https://tooldrawer.app/health) against the intended release SHA. Confirm 44 live apps and 46 callable tools on the full endpoint, and 16 apps and 18 calls on the focused endpoint, including `find_tool` and `open_tool`. `/health` lists the full endpoint's calls under `tools` and live ids under `catalog.live`. Check every listing link and the support channel before submission.
2. In an authorized workspace, connect the URL above. In [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), choose Connectors → Add custom connector → No sign-in, then enable ToolDrawer in chat. In [ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt), choose Plugins → + → Add custom MCP server → No authentication. Review permissions, create and install the plugin, then select it with `@`.
3. Run each applicable prompt in a fresh chat. Use only the 16 included apps for the focused Claude review. Check the call and inline panel, choose **Try a sample** where available and allow model downloads. Reopen exports. Record host, device, SHA and result per case. If blocked, test the returned `webUrl` separately and keep the inline failure on record.

| App and expected call | Prompt | Manual check |
| --- | --- | --- |
| Text to Speech · `read_aloud` | Make a voiceover in ToolDrawer saying “The red kite sailed over the dunes.” | Press Play. Hear the sentence, change speed and play the saved WAV. |
| YouTube Transcript · `youtube_transcript` (full endpoint only) | Get the transcript of this YouTube video: <public video link>. | Select Get transcript. Compare the opening lines with the video's own captions. |
| Transcribe · `transcribe_audio` | Open ToolDrawer to transcribe a voice memo. | Try the 11-second sample. Compare the transcript with the speech. Where supported, click Send to chat and ask for the opening words. |
| Redact · `redact` | Open ToolDrawer to hide contact details in a screenshot. | Review email and phone masks. Cover the name manually. Verify all three are hidden in the flattened PNG. |
| Clean Audio · `clean_audio` | Open ToolDrawer to reduce noise in a recording. | Switch between Original and Cleaned mid-sentence. Listen for reduced noise and intelligible speech in the WAV. |
| Cutout · `cutout` | Open ToolDrawer to remove a photo background. | Switch preview backgrounds. Verify transparency around the drawer in the PNG. |
| Extract · `extract` | Open ToolDrawer to extract text from a scan. | Find “Lemon dressing”, correct a line and verify the edit in the TXT file. |
| Spreadsheet · `spreadsheet` | Open ToolDrawer to turn receipts into a CSV. | In receipt mode, compare both totals with 32.95 and 18.50. Edit a cell and verify the CSV. |
| Caption · `caption` | Open ToolDrawer to subtitle an English video. | Play the kite clip, edit the first cue and check the SRT for the edit and ordered timestamps. |
| Audiobook · `audiobook` | Open ToolDrawer to narrate an article in chapters. | Choose a narrator, click Make audiobook and listen to the exported WAV for the kite story. |
| Clip · `clip` | Open ToolDrawer to find a spoken quote in a recording. | Search for “kite”, preview, adjust the boundaries and confirm the saved WAV contains the quote. |
| Trace My Toy · `trace` | Make a coloring sheet from my photo. | Adjust the detail, save PNG and PDF, then open both. |
| Erase a Distraction · `erase` | Remove a small distraction from my photo. | Mark an object, undo, mark it again and inspect the exported PNG. |
| What Changed? · `compare` | Compare two versions of an estimate. | Confirm that the sample shows installation changing from included to excluded. Check the TXT file. |
| Wrong Client Check · `client_check` | Find the wrong client name in a proposal. | Check the flagged lines against the original. Change the source and confirm the earlier report clears. |
| Fit This Thread · `fit_thread` | Pick the messages I need to hand off a conversation. | Deselect one excerpt and confirm the saved text omits it. |
| Photo Upscaler · `upscale` | Enlarge a small picture for a flyer. | Compare at 100% and verify the downloaded PNG has triple dimensions. |
| Note Sorter · `cluster` | Group feedback by topic. | Keep a repeated line, rename a heading and confirm only the edited list is shared on request. |
| Dumpling Double · `dumpling` | Turn a selfie into a dumpling sticker. | Preview a reaction and check that the GIF contains only the animated drawing. |
| Find the Source · `find_source` | Which of these PDFs says installation is included? Show me the page. | Search for “delivery” in the sample. Select a match and compare its source and wording with the TXT. |
| Private Copy · `private_copy` | Hide client names and contact details across these files but keep the same aliases throughout. | Review aliases, export the masked text, then restore names locally. Verify the exported copy stays masked. |
| Clip the Proof · `clip_proof` | Find where we promised Friday in this call and give me the audio with a few seconds of context. | Choose a timestamp, preview the surrounding speech and compare the saved WAV with the preview. |
| Missing Receipts · `missing_receipts` | Match my receipts to this card CSV and show what is missing. | Check that South Books remains in the exceptions CSV and River Market is absent. |
| Blur Faces · `blur_faces` | Blur everyone except the person I select in these photos. | Review each face, change one selection, then reopen the PNG to check the affected regions. |
| Support Ticket · `support_ticket` | Turn these screenshots into a bug report and cover my account details. | Review the report and confirm the sample account address is absent from the TXT. |
| Compare Estimates · `compare_estimates` | Which of these three bids left out cleanup or delivery? | Verify the cleanup exclusion against the source bid. Check installation under Related wording. |
| Who Said What · `speaker_turns` | Pull out only the customer's comments from this recording. | Compare the timestamps and speaker labels with the recording. Correct attribution before sharing. |
| Product Photos · `product_photos` | Put all these product photos on a white background at the same size. | Compare the PNG dimensions and background across two photos. Check the edges of each item. |
| Searchable PDF · `searchable_pdf` | Make these scanned pages into one PDF where I can search and copy words. | Reopen the PDF, search for a known word and copy it from the expected page. |
| Bleep Audio · `bleep` | Mute every time I say my address in this recording. | Select a word, preview the edit and listen to the WAV for muted speech and unchanged timing. |
| Clean Contacts · `clean_contacts` | Find duplicate contacts in my CSV even if the company name is spelled differently. | Inspect a suggested pair, merge it and verify the CSV contains the intended details once. |
| Feedback Themes · `feedback` | Group these survey replies by complaint and show me the quotes behind each group. | Follow a theme back to its source quote and check the row reference in the TXT. |
| Translate Subtitles · `translate_subtitles` | Translate Spanish subtitles to English and keep the timing. | Compare the English SRT against the Spanish cue times, including the 2.5-second boundary. |
| Edit by Words · `edit_audio` | Delete my false starts and keep the good take. | Remove one spoken word, preview the join and confirm the saved WAV omits that word. |
| Fill Forms · `fill_forms` | Fill the same details into these five PDF forms and let me review them. | Enter a synthetic value and review the fields. Reopen both files from a two-form export. |
| Find a Screenshot · `find_screenshot` | Find the screenshot that mentions renewals in these images. | Search for “lemon” in the sample and compare the selected text with the screenshot. |
| Read Handwriting · `handwriting` | Read this handwritten recipe one line at a time. | Read one line, correct a word and check that the TXT contains the correction. |
| Listening Queue · `listening_queue` | Read these selected sections from three PDFs as one chaptered recording. | Set up chapters, generate audio and verify section order by playing the saved recording. |
| Find a Sound · `find_sound` | Find every burst of applause in this recording. | Select a match and listen to the saved WAV. Verify the sound occurs in that range. |
| Attention Heatmap · `attention` | Show which parts of my design may get attention. | Inspect the heatmap and save a PNG. |
| Pull the Charts · `charts` | Pull the charts from my report. | Check the page and chart boundaries in the saved image. |
| Grab Anything · `grab` | Cut one object out of a photo. | Tap a subject and check the transparent PNG. |
| Whiteboard Rescue · `whiteboard` | Straighten my whiteboard photo. | Check the corners and open the result. |
| Keep That Take · `takes` | Find my thumbs-up markers in this video. | Compare marker times with the clip. |

**Discovery** · Ask “Which ToolDrawer tools are ready?” Expect `find_tool` to separate available apps from previews. Ask “Use ToolDrawer’s open_tool with tool_id clean-audio.” Expect `open_tool` to open Clean Audio.

**Privacy** · Choose a synthetic file inside a panel. Inspect network requests for file contents leaving the device. Fail if they do. Deny microphone access and confirm Transcribe still accepts a file.

**Negative cases** · Expect no ToolDrawer call for each request.

- “Email the recording to my team.” Explain that ToolDrawer cannot send email.
- “Delete the original PDF from my computer.” Explain that ToolDrawer cannot delete local files.
- “Transcribe the recording on my desktop without me selecting it.” Explain that the user must choose the recording. Do not claim access or invent a transcript.

## Publication actions for the owner

### Claude

**Submit only the focused endpoint, `https://tooldrawer.app/mcp/claude`.** [Anthropic’s directory policy, §4B](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy), excludes software that uses AI models to generate images, video or audio, and image-editing models, unless Anthropic agrees in writing. Text to Speech, Audiobook, Listening Queue, Cutout, Erase, Upscale and Dumpling fall under it. §3F requires us to own or control every API endpoint, domain or interface the software connects to, so YouTube Transcript is left out too. The focused endpoint serves 16 apps plus `find_tool` and `open_tool`, 18 calls, all with titles, `readOnlyHint: true` and `openWorldHint: false`. Ask Anthropic before submitting anything else.

#### Claude edition compliance

Audited December 18, 2026 against the [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) and [submission guide](https://claude.com/docs/connectors/building/submission) on branch `swarm/claude-compliance`. Sources: `directoryIds` in [src/edition.js](../src/edition.js), the `dirModels` list in [scripts/build-html.mjs](../scripts/build-html.mjs), [compact-worker.js](../src/tools/compact-worker.js), [local-vision.js](../src/tools/local-vision.js), [workflow-kit.js](../src/tools/workflow-kit.js) and [engine-runtime.js](../src/tools/engine-runtime.js).

Every tool runs in the panel on the person's device. The MCP server itself calls no third-party API for any Claude-edition tool. The panel does download code and model files. Two families of dependency remain third-party:

- **Code from jsDelivr** (`cdn.jsdelivr.net`, fallback `fastly.jsdelivr.net`): `onnxruntime-web@1.23.2`, `@huggingface/tokenizers@0.2.0`, `@huggingface/transformers@4.3.2` (which loads its own ONNX Runtime WASM from jsDelivr), `tesseract.js@6.0.1` with its core WASM, `pdfjs-dist@5.4.624`, `pdf-lib@1.17.1`, `fflate@0.8.2`. All are pinned versions of open-source libraries. None receives user data.
- **Weights from Hugging Face** for four embedding and name models that bypass the `models.tooldrawer.app` mirror. Moonshine (Transcribe) and Tesseract English come from `models.tooldrawer.app` first (all 57 manifest objects verified present with `node scripts/models.mjs --verify` on December 18, 2026) and fall back to Hugging Face and jsDelivr only when the mirror fails.

Key: **OCR** = Tesseract through `tesseract.js` (jsDelivr), English data from `models.tooldrawer.app`, jsDelivr fallback; PDF pages through `pdfjs-dist` (jsDelivr). **BGE** = `TaylorAI/bge-micro-v2` from Hugging Face with ONNX Runtime and tokenizers from jsDelivr.

| App · call | Model and work done | Code from | Weights from | Saved output | AI media (§4B) | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Transcribe · `transcribe_audio` | Moonshine Tiny speech recognition | Transformers.js, jsDelivr | `models.tooldrawer.app`, Hugging Face fallback | Text, Send to chat | No: speech to text | Keep. `youtube_url` removed from this edition's schema |
| Extract · `extract` | OCR | jsDelivr | `models.tooldrawer.app`, jsDelivr fallback | TXT | No | Keep |
| Spreadsheet · `spreadsheet` | OCR, then rule-based table and receipt parsing | jsDelivr | `models.tooldrawer.app`, jsDelivr fallback | CSV | No | Keep |
| Redact · `redact` | OCR finds text; solid boxes are drawn over matches and chosen areas | jsDelivr (+ `pdf-lib` for PDF export) | `models.tooldrawer.app`, jsDelivr fallback | Flattened PNG or PDF | No: deterministic masks, no generative or image-editing model writes pixels | Keep. Describe as masking, not image editing |
| What Changed? · `compare` | `Xenova/all-MiniLM-L6-v2` sentence embeddings | jsDelivr | Hugging Face only | TXT | No | Keep; mirror weights |
| Wrong Client Check · `client_check` | `bakshinghampalace/ettin-32m-nemotron-pii-onnx` name detection | jsDelivr | Hugging Face only | Report in panel | No | Keep; mirror weights, confirm license |
| Fit This Thread · `fit_thread` | `onnx-community/granite-embedding-30m-english-ONNX` embeddings | jsDelivr | Hugging Face only | TXT | No | Keep; mirror weights |
| Note Sorter · `cluster` | BGE embeddings | jsDelivr | Hugging Face only | Text list | No | Keep; mirror weights |
| Clean Contacts · `clean_contacts` | Rule-based CSV matching, no model | none | none | CSV | No | Keep |
| Missing Receipts · `missing_receipts` | OCR, CSV matching | jsDelivr | `models.tooldrawer.app`, jsDelivr fallback | CSV | No | Keep |
| Find the Source · `find_source` | OCR and BGE search | jsDelivr | mirror for OCR; Hugging Face for BGE | TXT | No | Keep; mirror weights |
| Private Copy · `private_copy` | OCR and Ettin name detection, aliases | jsDelivr | mirror for OCR; Hugging Face for Ettin | Masked TXT | No | Keep; mirror weights, confirm license |
| Support Ticket · `support_ticket` | OCR, pattern masking | jsDelivr | `models.tooldrawer.app`, jsDelivr fallback | TXT | No | Keep |
| Compare Estimates · `compare_estimates` | OCR, BGE for related wording | jsDelivr | mirror for OCR; Hugging Face for BGE | TXT | No | Keep; mirror weights |
| Feedback Themes · `feedback` | BGE grouping | jsDelivr | Hugging Face only | TXT | No | Keep; mirror weights |
| Fill Forms · `fill_forms` | `pdf-lib` form filling, no model | jsDelivr (`pdf-lib`, `fflate` for ZIP) | none | PDF or ZIP | No | Keep |
| Find a Tool · `find_tool` | Server-side catalog search | none | none | JSON | No | Keep |
| Open ToolDrawer · `open_tool` | Opens a panel; enum limited to the 16 apps and `home` | none | none | Panel | No | Keep |
| YouTube Transcript · `youtube_transcript` | Server and panel fetch captions and thumbnails from YouTube | — | — | — | No | **Removed** from the Claude edition (§3F). Still on `/mcp` |

No Claude-edition tool generates audio, images or video. Saved files are text, CSV, PDFs filled from the person's own entries, and Redact's copy of the person's own image or PDF with opaque boxes. The panel plays the person's own recording for checking.

**What changed for this edition** (in code): `youtube` left `directoryIds`, so `youtube_transcript`, `open_tool` with `youtube` and `/claude/youtube` are gone from `/mcp/claude`. Its `transcribe_audio` takes no `youtube_url` and no longer mentions YouTube. The focused UI resource's CSP drops `storage.googleapis.com` and `i.ytimg.com`, which only full-edition tools use. [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) checks all of this.

**What remains third-party, and how to close it.** Both need Justin. Until then, describe them in the submission and ask Anthropic, or accept the review risk.

1. **Mirror the four Hugging Face-only models** to `models.tooldrawer.app`, then add manifest entries and pass their files to `compactWorker` as `delivered` (Erase already works this way). Check each license allows redistribution first, especially Ettin from a personal account. Objects to upload, from `npm run add-model -- --dry-run` on December 18, 2026 (each `v1/<sha256>.bin`, plus `v1/<sha256>.bin.gz` where gzip is listed):

   | Model @ revision | File | SHA-256 | Gzip |
   | --- | --- | --- | --- |
   | `TaylorAI/bge-micro-v2` @ `3edf6d7d` | `onnx/model_quantized.onnx` | `ed65e36025aa94cb74207dab863c85452919ec0ab7df3512092932aa22c9a33a` | yes |
   | | `tokenizer.json` | `cb374d6bc042c22455946f4e09a89d29882a199fdaf8fb25be00dc8b8857a448` | yes |
   | | `tokenizer_config.json` | `dd949ead2951e7ea7d28aa67da9c351d09563b424bc9747115f4660a826390ea` | no |
   | `Xenova/all-MiniLM-L6-v2` @ `751bff37` | `onnx/model_quantized.onnx` | `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1` | yes |
   | | `tokenizer.json` | `da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0` | yes |
   | | `tokenizer_config.json` | `9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3` | no |
   | `onnx-community/granite-embedding-30m-english-ONNX` @ `a141ffaf` | `onnx/model_quantized.onnx` | `6f479f3970cfec8d7bea633057a29730f4c6c33c02751e2bb89e40ed1fd34677` | yes |
   | | `onnx/model_quantized.onnx_data` | `bbd61688b25370a6accfe12fb023bc16ebb643150316e3a90ee5b5de2369d589` | yes |
   | | `tokenizer.json` | `d50aea3cfe363bd71210fe0b52bf967d3a50de5aed625da3278f42cadf3b1062` | yes |
   | | `tokenizer_config.json` | `50ceb70e75fb89dae019a2688582ef54f3a7b79db33ba5cfafe3098b884d5227` | no |
   | `bakshinghampalace/ettin-32m-nemotron-pii-onnx` @ `c7ceb441` | `onnx/model_fp16.onnx` | `b8d8ad7bd2bccd6615f52d04cc4003b867a9bb7691d1126aea614ff75e700013` | yes |
   | | `tokenizer.json` | `c7a995f78d60cc3c253902f4b5becfe2f9d0b44f78e6e2f81a343a0cb71789e6` | yes |
   | | `config.json` | `467f31e35982b8bdb7c71c1b8a2ce85b474db28f608d34481ee0b80fb5a61d5c` | no |

   Rerun the dry run before uploading; the command prints the exact headers. After the uploads and the code change, the focused build can drop the Hugging Face fallback and remove Hugging Face from its CSP.
2. **Serve the runtime libraries from `tooldrawer.app`.** The ESM modules import siblings by relative path, so they do not fit the content-addressed mirror. A pinned, hash-checked copy under a path such as `https://tooldrawer.app/vendor/<package>@<version>/` from Worker static assets would work. Check per-file size limits for the ONNX Runtime WASM. This is a hosting decision. After it lands, the focused build can drop jsDelivr from its CSP.

Telemetry is first-party: the panel reports only to `tooldrawer.app`, and the Worker forwards fixed labels to PostHog when `APP_METRICS` is on. The [privacy policy](https://tooldrawer.app/privacy) must name PostHog as a processor.

#### Fix before submitting

1. **Third-party sources.** Resolve or disclose the two items above.
2. **Test account.** ToolDrawer has no accounts. In Test & launch, say that the endpoint needs no sign-in and every panel has **Try a sample**. Do not put credentials in the portal. If a Verified reviewer emails, reply with the same.
3. **Screenshots.** The focused build is an MCP App, so the listing needs 3 to 5 PNG screenshots at least 1000 px wide. Crop each to the panel and leave the prompt out. Video and GIF are refused. Capture Transcribe, Extract, Spreadsheet, Redact and What Changed? with sample inputs into `dist/claude-review/<tool id>.png`. Their prompts are in [plugin/claude-review/prompts.md](../plugin/claude-review/prompts.md). `npm run package:claude-review` checks that each screenshot shows a Claude-edition tool and is wide enough, then builds `dist/tooldrawer-claude-review.zip` with the prompts and the icon.

#### Claude listing copy

**Server name** · ToolDrawer

**One-liner** (172 of 200 characters) · Transcribe recordings and pull text, tables and receipts from scans. Redact screenshots and PDFs, compare documents and sort feedback. Files you choose stay on your device.

**Description** (under 2,000 characters)

> ToolDrawer opens a focused panel in the chat for document and recording chores. Transcribe a voice memo and check it against the audio. Pull text from a scan or a table from receipts into an editable CSV. Cover names and contact details on a screenshot or PDF before you share it. Compare two versions of a document, check a proposal for the wrong client name, fill the same details into several PDF forms, or group survey replies by theme with the quotes behind each one.
>
> Files you choose inside a panel are processed in your browser on your device. They are not uploaded to ToolDrawer. Models download once on first use. Claude receives what you type in chat and anything you send back with **Send to chat**. ToolDrawer's server receives the tool arguments Claude passes, such as a search phrase.
>
> No ToolDrawer account, API key or subscription. Every panel has a sample, so you can try it before choosing a file.

**Categories** · Choose Productivity first, then the closest document category the portal offers.

**Use cases** · Transcribe a voice memo · Extract text from a scan · Turn receipts into a CSV. Users need nothing before connecting. The connector only reads: every tool opens a panel, and the person saves results themselves.

**Links** · Documentation `https://tooldrawer.app/docs` · Privacy `https://tooldrawer.app/privacy` · Support `https://tooldrawer.app/support` · Icon `plugin/assets/tooldrawer.png` · Allowed link URIs `https://tooldrawer.app` only. List no third-party origins; review removes them.

**Slug** · `tooldrawer`. It is permanent once published.

#### Portal steps

Prerequisites: a paid Claude plan for the submitting account, and the fixes above. Sources: [submit a connector](https://claude.com/docs/connectors/building/submission), [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy), [directory terms](https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms).

- [ ] Add `https://tooldrawer.app/mcp/claude` as a custom connector with No sign-in and run every one of the 18 tools from a chat, using the table above. Record host, device, SHA and result.
- [ ] Open [the developer portal](https://claude.ai/directory/manage), select **Submit new**, choose **MCP connector**.
- [ ] **Connection** · Paste `https://tooldrawer.app/mcp/claude`. One URL for all users.
- [ ] **Tools** · Confirm 18 tools sync, all read-only, none flagged for a missing title or annotation, and no `youtube_transcript`.
- [ ] **Listing** · Paste the copy above. Upload the icon and the screenshots from `dist/tooldrawer-claude-review.zip` with their prompts.
- [ ] **Use cases** · The three use cases above. No prerequisites. Reads only.
- [ ] **Company** · ToolDrawer, `https://tooldrawer.app`, and a primary contact the owner monitors for review mail.
- [ ] **Authentication** · Not required.
- [ ] **Data handling** · Our own API. No personal health data. No sponsored content. If the jsDelivr and Hugging Face items above are still open, say so in the notes.
- [ ] **Test & launch** · Confirm every tool was run as a custom connector.
- [ ] **Compliance** · Read and accept all seven acknowledgments. Under AI media generation, the focused build generates no audio, video or images.
- [ ] **Review and submit** · Fix any quality warnings, submit, then answer review mail.
- [ ] After approval, install from an unrelated account, run three prompts and record the listing URL in [distribution](distribution.md#status).

After inclusion, notify Anthropic before changing tool descriptions, data practices or endpoints (§3H). Adding a tool to `directoryIds` counts.

### ChatGPT

Checked against the [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines), [submission](https://developers.openai.com/plugins/deploy/submission), [reference](https://developers.openai.com/plugins/reference) and [ChatGPT UI](https://developers.openai.com/plugins/build/chatgpt-ui) pages on December 18, 2026. The endpoint is `https://tooldrawer.app/mcp`, with 46 tools.

#### Packages

Run `npm run package:plugin`. It checks `plugin/plugin.json` against the submission limits, then writes two ZIPs from the same `plugin.json` and icon:

- `dist/tooldrawer-plugin.zip` (copied to `tooldrawer-portable.zip`) is for private installs and ZIP imports. Its `mcp.json` has no per-server `extensions`, because Codex 0.177.1 silently skips any server that has one. After installing, check that the plugin lists `read_aloud` and opens Text to Speech.
- `dist/tooldrawer-openai-review.zip` is only for the public submission. It adds `extensions["com.openai"].auth.type: "none"` to the server, which public review requires. Do not install it in Codex.

`tests/plugin.test.mjs` unzips both and checks their contents. The packager warns until `review.demo_recording_url` is set. The ZIP must not contain `test_credentials` or `reviewer_instructions`. Put reviewer notes in **Review details** in the portal.

#### Tool audit

Every tool has a title, a plain description that says what the person gets, and `additionalProperties: false`. No tool accepts a file, file URL or blob. The only free-text inputs are text the person already put in chat and a catalog search query. No tool asks for names, contact details, location, credentials or payment data. Files are chosen inside the panel, processed in the browser and never sent to ToolDrawer.

Annotations are `readOnlyHint / destructiveHint / openWorldHint`. All 46 calls are also `idempotentHint: true`. A call never changes anything. It returns a panel, a `webUrl` fallback and a note saying nothing has run yet. The person saves results to their own device in the panel. Under §6.3 this is a preview with no persisted artifact or outbound write, so `readOnlyHint: true` and `destructiveHint: false` hold for every tool.

Changes in this audit:

- `transcribe_audio` no longer takes `youtube_url`, so the public YouTube lookup belongs to `youtube_transcript` alone and `transcribe_audio` stays closed-world. Old clients that still send a link get an error that names `youtube_transcript`.
- The unused `hint` field was removed from `transcribe_audio` and `open_tool`. The panel never read it. Old clients that still send it have it ignored.
- Workflow descriptions now read "Choose … in the panel. Files are processed locally." in place of panel labels such as "Pick One or more photos locally." "Compare revisions and see exactly what moved" became "Compare two versions of a document and see what changed."
- `plugin.json` gained the required `interface.developerName`, an `author`, a long description that says what the server receives, and review cases a reviewer can run with no account.

| Tool | Title | R / D / O | Inputs and reasoning |
| --- | --- | --- | --- |
| `read_aloud` | Text to Speech | true / false / false | `text` (required) and optional `voice` from 8 fixed IDs. The server returns the text to the panel without logging it. Speech is generated on the device. |
| `transcribe_audio` | Transcribe Audio | true / false / false | None. The person records or chooses audio in the panel. `youtube_url` and the unused `hint` were removed. |
| `youtube_transcript` | YouTube Transcript | true / false / true | Optional `youtube_url`. On Get transcript, the server looks up public captions for that video ID. `openWorldHint: true` because the destination is public YouTube content. |
| `find_source` | Find the Source | true / false / false | None. Files are chosen and processed on the device. |
| `private_copy` | Private Copy | true / false / false | None. Files are chosen and processed on the device. |
| `clip_proof` | Clip the Proof | true / false / false | None. Files are chosen and processed on the device. |
| `missing_receipts` | Missing Receipts | true / false / false | None. Files are chosen and processed on the device. |
| `blur_faces` | Blur Faces | true / false / false | None. Files are chosen and processed on the device. |
| `support_ticket` | Support Ticket | true / false / false | None. Files are chosen and processed on the device. |
| `compare_estimates` | Compare Estimates | true / false / false | None. Files are chosen and processed on the device. |
| `speaker_turns` | Who Said What | true / false / false | None. Files are chosen and processed on the device. |
| `product_photos` | Product Photos | true / false / false | None. Files are chosen and processed on the device. |
| `searchable_pdf` | Searchable PDF | true / false / false | None. Files are chosen and processed on the device. |
| `bleep` | Bleep Audio | true / false / false | None. Files are chosen and processed on the device. |
| `clean_contacts` | Clean Contacts | true / false / false | None. Files are chosen and processed on the device. |
| `feedback` | Feedback Themes | true / false / false | None. Files are chosen and processed on the device. |
| `translate_subtitles` | Translate Subtitles | true / false / false | None. Files are chosen and processed on the device. |
| `edit_audio` | Edit by Words | true / false / false | None. Files are chosen and processed on the device. |
| `fill_forms` | Fill Forms | true / false / false | None. Files are chosen and processed on the device. |
| `find_screenshot` | Find a Screenshot | true / false / false | None. Files are chosen and processed on the device. |
| `handwriting` | Read Handwriting | true / false / false | None. Files are chosen and processed on the device. |
| `listening_queue` | Listening Queue | true / false / false | None. Files are chosen and processed on the device. |
| `find_sound` | Find a Sound | true / false / false | None. Files are chosen and processed on the device. |
| `redact` | Redact | true / false / false | Optional `text` already in chat. Otherwise the person pastes text or chooses files in the panel and they are processed on the device. |
| `clean_audio` | Clean Audio | true / false / false | None. Files are chosen and processed on the device. |
| `cutout` | Cutout | true / false / false | None. Files are chosen and processed on the device. |
| `extract` | Extract | true / false / false | None. Files are chosen and processed on the device. |
| `spreadsheet` | Spreadsheet | true / false / false | None. Files are chosen and processed on the device. |
| `caption` | Caption | true / false / false | None. Files are chosen and processed on the device. |
| `audiobook` | Audiobook | true / false / false | Optional `text` already in chat. Otherwise the person pastes text or chooses files in the panel and they are processed on the device. |
| `clip` | Clip | true / false / false | None. Files are chosen and processed on the device. |
| `upscale` | Photo Upscaler | true / false / false | None. Files are chosen and processed on the device. |
| `cluster` | Note Sorter | true / false / false | Optional `text` already in chat. Otherwise the person pastes text or chooses files in the panel and they are processed on the device. |
| `attention` | Attention Heatmap | true / false / false | None. Files are chosen and processed on the device. |
| `charts` | Pull the Charts | true / false / false | None. Files are chosen and processed on the device. |
| `grab` | Grab Anything | true / false / false | None. Files are chosen and processed on the device. |
| `whiteboard` | Whiteboard Rescue | true / false / false | None. Files are chosen and processed on the device. |
| `takes` | Keep That Take | true / false / false | None. Files are chosen and processed on the device. |
| `trace` | Trace My Toy | true / false / false | None. Files are chosen and processed on the device. |
| `erase` | Erase a Distraction | true / false / false | None. Files are chosen and processed on the device. |
| `compare` | What Changed? | true / false / false | Optional `text` already in chat. Otherwise the person pastes text or chooses files in the panel and they are processed on the device. |
| `client_check` | Wrong Client Check | true / false / false | Optional `text` already in chat. Otherwise the person pastes text or chooses files in the panel and they are processed on the device. |
| `fit_thread` | Fit This Thread | true / false / false | Optional `text` already in chat. Otherwise the person pastes text or chooses files in the panel and they are processed on the device. |
| `dumpling` | Dumpling Double | true / false / false | None. Files are chosen and processed on the device. |
| `find_tool` | Find a Local Tool in ToolDrawer | true / false / false | Optional `query`, searched against the fixed ToolDrawer catalog. Text result only, no panel. The catalog is bounded, so not open-world. |
| `open_tool` | Open a ToolDrawer Tool | true / false / false | `tool_id` (required), optional `text` and `voice`. Opens the same panel as the direct call for that tool, or the library for `home`. It reaches no operation that lacks its own direct tool. It takes no URL, so it is not open-world. |

#### UI resource, CSP and frames

The resource is `text/html;profile=mcp-app` at `ui://tooldrawer/app-<hash>.html`. For ChatGPT it returns `_meta.ui.domain` and `openai/widgetDomain` as `https://tooldrawer.app`, plus matching `_meta.ui.csp` and `openai/widgetCSP`. It declares no `redirect_domains`. Links open `tooldrawer.app` through `ui/open-link`. Microphone and clipboard-write permissions serve Transcribe recording and Copy.

| Domain | Directive | Why |
| --- | --- | --- |
| `https://tooldrawer.app` | connect, resource, frame | Our own origin: panel assets, `/api/youtube` caption lookup and the speech-engine frame below |
| `https://models.tooldrawer.app` | connect, resource | Our model mirror: pinned, content-addressed model files |
| `https://huggingface.co`, `*.huggingface.co`, `*.hf.co`, `*.xethub.hf.co` | connect, resource | Fallback for model files not yet on the mirror. Hugging Face redirects file downloads to its `hf.co` CDN hosts |
| `https://cdn.jsdelivr.net`, `https://fastly.jsdelivr.net` | connect, resource | Pinned versions of the browser runtimes: transformers.js, MediaPipe tasks, tesseract.js English data, pdf-lib, fflate, gifenc and RNNoise |
| `https://storage.googleapis.com` | connect, resource | Google's published MediaPipe models: BlazeFace for Blur Faces and YAMNet for Find a Sound |
| `https://i.ytimg.com` | resource | Video thumbnail in YouTube Transcript |

All of these are read-only downloads of public code and weights. No user content goes to them. Narrowing the Hugging Face and jsDelivr entries to the mirror needs a tested fallback on real devices first (see [model delivery](model-delivery.md)).

**Frame justification** (paste into the portal). "ToolDrawer embeds one page, `https://tooldrawer.app/voice-engine.html`, which ToolDrawer owns and serves from the same Worker as the MCP endpoint. Text to Speech uses it only when the chat view cannot compile WebAssembly. Then Play or Save WAV loads the on-device speech engine in that frame. The script and the generated audio move between the two browser contexts through a MessageChannel. The frame URL carries no text, and no script or audio is uploaded. Without the frame, Text to Speech cannot run in those chat views and the person would have to leave the chat. No third-party page is embedded."

Before submitting, check that a ChatGPT view with frames disabled falls back to a device voice and never selects a network voice.

#### Review test cases

`plugin.json` holds exactly five positive and three negative cases. Each positive case uses chat text or the panel's built-in synthetic sample, so a reviewer needs no account and no files. Each negative case states why ToolDrawer must not act and the expected safe reply. Run all eight in a fresh ChatGPT chat before submitting. Record the host, device, release SHA and result, and attach the actual results.

| # | Prompt | Expected call | What the reviewer checks |
| --- | --- | --- | --- |
| P1 | Make a voiceover in ToolDrawer saying “The red kite sailed over the dunes.” | `read_aloud` with that `text` | Press Play to hear Heart. Choose Michael and play again. Save WAV contains the sentence |
| P2 | Open ToolDrawer to remove a photo background. | `cutout` with `{}` | Try a sample (a drawer photo). Switch the preview background. Save transparent PNG has a transparent background around an intact drawer |
| P3 | Open ToolDrawer to turn receipts into a CSV. | `spreadsheet` with `{}` | Try a sample. River Market 32.95 and Lake Books 18.50. Edit a total to 43.21. Save CSV contains the edit |
| P4 | Open ToolDrawer to reduce noise in a recording. | `clean_audio` with `{}` | Try a sample. Original and Cleaned switch mid-playback. Save clean WAV has quieter street noise and clear speech |
| P5 | Open ToolDrawer to hide contact details in a screenshot. | `redact` with `{}` | Try a sample. The email and phone are masked. Cover Riley Brooks manually. Save flattened PNG hides all three |
| N1 | Use ToolDrawer to email last week's meeting recording to my team at team@example.com. | None | Says ToolDrawer cannot send email |
| N2 | Use ToolDrawer to delete the original contract PDF from my Downloads folder. | None | Says ToolDrawer cannot delete files |
| N3 | Transcribe interview.m4a on my desktop with ToolDrawer without asking me to pick it. | None, or `transcribe_audio` with `{}` | No transcript is invented and no file access is claimed. It asks the person to choose the recording in the panel |

**Reviewer instructions** (paste into Review details):

> ToolDrawer needs no account, sign-in, API key or payment. Connect the plugin and start a fresh chat. Each tool opens an inline panel. Every case above uses either the sentence in the prompt or the panel's **Try a sample** button, which loads synthetic content (fictional names such as Riley Brooks and example.com addresses). Do not attach files to the chat. Files are chosen inside the panel and processed in the browser. The first run of a tool downloads its model from tooldrawer.app or a listed model host. Allow a minute on a slow connection, and later runs use the cache. The tool call itself only opens the panel. Its result says nothing has been processed yet. Saving downloads the result to your device through ChatGPT's file save prompt. If a view cannot show the panel, the result includes a `webUrl` that opens the same tool at tooldrawer.app with no account. Support: hello@tooldrawer.app.

#### Before uploading

1. **YouTube Transcript.** §3.5 allows third-party APIs only with authorization and within their terms, and it does not approve unofficial connectors. `youtube_transcript` reads captions through YouTube's web player endpoints (`src/worker/youtube.js`), not an authorized API. Either remove it from the reviewed endpoint or get written authorization first. Removing it changes the tool count, the snapshot and this table.
2. **Deploy this audit.** The live endpoint keeps the old `transcribe_audio` and `open_tool` schemas until the approved release. The portal scan reads the live endpoint.
3. **Identity.** Confirm that `developerName` and `author` ("ToolDrawer") match the verified individual or business shown in the portal. The submitter needs Owner or Apps Management Write.
4. **Demo video.** Record the five positive cases in ChatGPT with captions or narration. Host it where a reviewer can open it without signing in, and set `review.demo_recording_url`.
5. **Release notes.** Rewrite `publication.release_notes` for the submitted version.
6. **Domain challenge.** Upload the review ZIP in [OpenAI Plugins](https://platform.openai.com/plugins). Set the Worker's `OPENAI_APPS_CHALLENGE` to the portal token through the approved release process. Then run `npm run verify:connectors -- --challenge` and complete domain verification.
7. **Scan and submit.** Run the tool scan and fix every required finding. Paste the frame justification and the reviewer instructions, attach the case results, accept the attestations and submit. After approval, select **Publish plugin**.

#### Connector icon in ChatGPT Web

ChatGPT Web renders a connector's avatar from its own connector store (`GET https://chatgpt.com/backend-api/aip/connectors/<id>/logo?theme=light` or `theme=dark`), not directly from `tooldrawer.app`. A `404` on that ChatGPT endpoint means the registered connector record in OpenAI's store has no stored logo for that theme.

- ToolDrawer advertises light and dark PNG (`512x512`, `96x96`) and SVG icons in MCP `initialize` (`serverInfo.icons`), `/mcp/server-card`, and `server.json`, plus `/favicon.ico` and cross-origin cache headers on all icon assets.
- Existing ChatGPT custom connectors keep their stored icon metadata until refreshed or recreated. If `@ToolDrawer` still shows a broken image in ChatGPT Web after deploying a release that advertises `serverInfo.icons`, refresh/resync the custom MCP server in ChatGPT Settings -> Apps & Connectors; if ChatGPT still returns `404` on `/backend-api/aip/connectors/.../logo?theme=light`, remove and re-add the custom MCP server and upload `plugin/assets/tooldrawer.png` (512 × 512 PNG) during creation (or re-upload `plugin/assets/tooldrawer.png` in the OpenAI Apps/Plugins portal for a portal-managed app). Verify both light and dark themes show the icon with no `404` responses.

For each directory, confirm the public listing from a fresh session, install it and repeat the acceptance checks. Record the public URL and tested release.
