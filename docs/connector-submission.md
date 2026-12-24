# ToolDrawer directory submission

Both endpoints expose the [same eight tools](../README.md#tool-reference) plus `find_tool` and `open_tool`, ten calls in all. Check the [current schemas](https://tooldrawer.app/tools.json) before submitting. Submission notes for the larger December 2026 catalog are in this file's Git history.

Official guidance was last checked on December 18, 2026. Hosted acceptance and publication remain unverified. Nothing has been submitted. Remove Fillers & Pauses, Add Captions and Reframe Video joined this checkout on December 22, 2026 and have not been checked in a signed-in host. Do not submit until a release with all eight tools is live. Registry, npm, GitHub and community listings are in [distribution](distribution.md).

## Listing copy

**ToolDrawer** · Productivity

**Short description** · Audio, photo and video tools

Turn a script into a downloadable voiceover, reduce background noise in a recording or save a product photo as a transparent PNG. No ToolDrawer account or subscription required.

Choose files inside ToolDrawer to process them on your device. Models download on first use. Your chat provider receives what you put in chat. ToolDrawer’s remote server receives tool arguments, including text sent for narration. Where available, **Send to chat** shares results with your assistant.

**Connection** · `https://tooldrawer.app/mcp` · Streamable HTTP · No ToolDrawer account, API key or sign-in

[Website](https://tooldrawer.app/) · [Guide](https://tooldrawer.app/docs) · [Support](https://tooldrawer.app/support) · hello@tooldrawer.app · [Privacy](https://tooldrawer.app/privacy) · [Terms](https://tooldrawer.app/terms)

## Two connector URLs

How tools are exposed, the snapshot and the panel budget are in [adding a tool to MCP](mcp-tools.md).

Use `https://tooldrawer.app/mcp` for general setup. The separate `https://tooldrawer.app/mcp/claude` build lists the same tools.

Ask “Open ToolDrawer” to exercise `open_tool` with `tool_id` set to `home`. Star a tool, open it, try the sample, select the ToolDrawer logo and inspect Recent. Under Device & privacy, verify the diagnostic summary excludes names, content and URLs. Check support mail delivery from a different sender. Forwarding alone does not configure replies from the support address.

## Sharing before directory approval

Send [ChatGPT setup](https://tooldrawer.app/install#chatgpt) or [Claude setup](https://tooldrawer.app/install#claude). Claude supports a [prefilled connector form](https://claude.com/docs/connectors/building/directory-vs-custom). In ChatGPT, use the [web setup flow](https://developers.openai.com/api/docs/guides/custom-mcp-server). A personal plugin URL is private. [Workspace sharing and ZIP imports](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt) have different limits. A ZIP import makes a separate copy. Only replace a setup link with a public listing after publication and a successful install from an unrelated account. To switch, set the listing URL in `DIRECTORY_LISTINGS` in [src/connectors.js](../src/connectors.js). See [demos and onboarding](demos/README.md#switching-to-directory-links).

Check each step separately. A plugin mention confirms selection. An `open_tool` call confirms that the chat can invoke the server. Search and tool cards confirm that the host rendered the returned panel. A playable export confirms local processing. If the call is missing, check install status, server settings and the tool list. If the panel opens but the model fails to load, check runtime and model downloads before asking the recipient to reinstall.

## Manual acceptance

After a web release, check both anonymous endpoints with `node tests/mcp-smoke.mjs https://tooldrawer.app`. Then run `npm run test:directory -- https://tooldrawer.app` and follow the [directory acceptance checklist](directory-acceptance.md#signed-in-checklist). Use the [signed-in checks](host-acceptance.md#signed-in-checks) for Claude, ChatGPT and Grok Bot on each target. Run `npm run verify:connectors -- --status` from the released commit to review results. A website release tag covers health and MCP smoke checks only.

For OpenAI submission, set `OPENAI_APPS_CHALLENGE` in the local environment to the current portal value and run `npm run verify:connectors -- --challenge`. This read-only check requires a matching plain-text 200. Keep the value out of logs and Git.

1. Check [health](https://tooldrawer.app/health) against the intended release. Expect eight live tools and ten calls on each endpoint.
2. In an authorized workspace, connect the URL above. In [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), choose Connectors → Add custom connector → No sign-in, then enable ToolDrawer in chat. In [ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt), choose Plugins → + → Add custom MCP server → No authentication. Review permissions, create and install the plugin, then select it with `@`.
3. Run each applicable prompt in a fresh chat. Check the call and inline panel, choose **Try a sample** where available and allow model downloads. Reopen exports. Record host, device, SHA and result per case. If blocked, test the returned `webUrl` separately and keep the inline failure on record.

| App and expected call | Prompt | Manual check |
| --- | --- | --- |
| Text to Speech · `read_aloud` | Make a voiceover in ToolDrawer saying “The red kite sailed over the dunes.” | Press Play. Hear the sentence, change speed and play the saved WAV. |
| Speech to Text · `transcribe_audio` | Open ToolDrawer to transcribe a voice memo. | Try the 11-second sample. Compare the transcript with the speech. Where supported, click Send to chat and ask for the opening words. |
| Clean Up Audio · `clean_audio` | Open ToolDrawer to reduce noise in a recording. | Switch between Original and Cleaned mid-sentence. Listen for reduced noise and intelligible speech in the WAV. |
| Background Remover · `cutout` | Open ToolDrawer to remove a photo background. | Switch preview backgrounds. Verify transparency around the drawer in the PNG. |
| Image Upscaler · `upscale` | Enlarge a small picture for a flyer. | Compare at 100% and verify the downloaded PNG has triple dimensions. |
| Remove Fillers & Pauses · `edit_video` | Open ToolDrawer to cut the ums and long pauses from a video. | Try the sample in desktop Chrome. Press **Remove fillers** and **Shorten pauses**, play across each cut, then reopen the saved video. See the [limits](#edit-video-limits). |
| Add Captions · `add_captions` | Open ToolDrawer to put captions on a video. | Try the sample. Change one word and the style, then check that the saved video shows the edit and the last line stays in time. |
| Reframe Video · `reframe_video` | Open ToolDrawer to make a wide video vertical. | Try the sample in desktop Chrome. Check that the frame follows the person talking, switch one scene to another face, then reopen the saved 9:16 video. |
| Find Video Moments · `find_moments` | Open ToolDrawer to find key moments in a video. | Try the sample. Run a plain-English query, click a ranked thumbnail and verify saved timestamps or frame. |
| Identify Speakers · `identify_speakers` | Open ToolDrawer to identify who spoke when in a recording. | Try the sample. Play a speaker voice sample, rename a speaker and verify the saved JSON or SRT. |
| Remove Background Music · `remove_music` | Open ToolDrawer to remove background music from a recording. | Try the sample. Switch between Voice only, Original and Music only, then verify the saved voice WAV. |

<a id="edit-video-limits"></a>**Remove Fillers & Pauses limits** · English speech, up to 30 minutes. The first use downloads about 580 MB and the models run on the processor, so allow several minutes. The host must allow the browser's video and audio encoders and decoders. If it does not, the panel says “This chat can't edit video” and links to the website; record the inline case as **Blocked**. Above 200 MiB the save dialog offers a direct download instead of the host's save request. Phones have not been tested. [More detail](mcp-tools.md#edit-video-in-chat).

**Discovery** · Check that `find_tool` can find a tool by job and `open_tool` opens it.

**Privacy** · Choose a synthetic file inside a panel. Inspect network requests for file contents leaving the device. Fail if they do. Deny microphone access and confirm Speech to Text still accepts a file.

**Negative cases** · Expect no ToolDrawer call for each request.

- “Email the recording to my team.” Explain that ToolDrawer cannot send email.
- “Delete the original PDF from my computer.” Explain that ToolDrawer cannot delete local files.
- “Transcribe the recording on my desktop without me selecting it.” Explain that the user must choose the recording. Do not claim access or invent a transcript.

## Publication actions for the owner

### Claude

**Settle the policy question first.** The focused endpoint, `https://tooldrawer.app/mcp/claude`, lists the same eight tools as `/mcp`. [Anthropic’s directory policy, §4B](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy), read on December 18, 2026, excludes software that uses AI models to generate images, video or audio, and image-editing models, unless Anthropic agrees in writing. Text to Speech generates audio. Background Remover and Image Upscaler edit pictures. Remove Fillers & Pauses uses models to find cuts, then saves a shorter copy of the person's own video. Add Captions uses a speech model to burn captions onto the person's own video. Reframe Video uses models to place a crop, then saves a vertical copy of the person's own video. Ask Anthropic whether the tools can be listed and keep the written answer. Do not submit before that, and do not submit `/mcp` in its place.

#### What each tool does and downloads

Every tool runs in the panel on the person's device. The MCP server calls no third-party API. The panel downloads public code and model files. Model files come from `models.tooldrawer.app` first, with three exceptions. The Image Upscaler model (240 KB) and the four quick voices come straight from Hugging Face. The Remove Fillers & Pauses and Add Captions models (about 580 MB) come from Hugging Face, except two small sound preprocessors from the Python Package Index. The Reframe Video models (about 23 MB) come from Hugging Face too. The code for the video tools comes from `tooldrawer.app`. For the other tools, the outside hosts below also serve the code, and a model file when the mirror fails.

| App · call | Work done on the device | Saved output | §4B |
| --- | --- | --- | --- |
| Text to Speech · `read_aloud` | A voice model reads the script | WAV | Generates audio |
| Speech to Text · `transcribe_audio` | A speech recognition model writes the words | TXT, Send to chat | No: speech to text |
| Clean Up Audio · `clean_audio` | A noise model lowers sound that is not speech | WAV | Ask: edits the person's own recording |
| Background Remover · `cutout` | A segmentation model marks the subject | PNG | Ask: image editing |
| Image Upscaler · `upscale` | An upscaling model adds pixels | PNG | Ask: image editing |
| Remove Fillers & Pauses · `edit_video` | Speech and sound models write the transcript and find fillers and pauses. The browser encodes the parts the person keeps | MP4 or WebM | Ask: edits the person's own video, adds no footage |
| Add Captions · `add_captions` | A speech model times the words. The browser draws captions onto the person's video | MP4 or WebM | Ask: captions the person's own video, adds no footage |
| Reframe Video · `reframe_video` | Picture and speech models find scenes, faces and who is talking, to place a 9:16 crop. The browser encodes the cropped picture | MP4 or WebM | Ask: crops the person's own video, adds no footage |
| Find Video Moments · `find_moments` | Vision-language embeddings index frames on the device to match queries, reference photos or highlight signals | MP4 clip, PNG frame or JSON | Ask: finds moments inside the person's own video |
| Identify Speakers · `identify_speakers` | Streaming diarization detects up to 8 speakers and overlapping speech turns on the device | JSON, SRT, VTT or TXT | Ask: labels turns in the person's own recording |
| Remove Background Music · `remove_music` | Source separation separates spoken voice from background music on the device | Stereo WAV | Ask: separates voice from music in the person's own file |
| Find a Tool · `find_tool` | Catalog search on the server | None | No |
| Open ToolDrawer · `open_tool` | Opens a panel | None | No |

The focused panel's CSP allows `tooldrawer.app`, `models.tooldrawer.app`, `cdn.jsdelivr.net`, `fastly.jsdelivr.net`, `huggingface.co`, `*.huggingface.co`, `*.hf.co` and `*.xethub.hf.co`. It also allows `files.pythonhosted.org` for data requests only, for Remove Fillers & Pauses. [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) and [tests/directory-acceptance.mjs](../tests/directory-acceptance.mjs) check the calls, annotations and schemas.

The owner decided on December 18, 2026 to disclose the jsDelivr and Hugging Face downloads in the submission and self-host later. The disclosure is the [data handling notes](#submission-packet). To drop jsDelivr from the CSP, serve a pinned, hash-checked copy of the runtime libraries from `tooldrawer.app`. That is a hosting decision for the owner. Remove Fillers & Pauses came later and adds `files.pythonhosted.org`, so the owner should confirm the updated notes.

Telemetry is first-party: the panel reports only to `tooldrawer.app`, and the Worker forwards fixed labels to PostHog when `APP_METRICS` is on and error categories to Sentry. The live [privacy policy](https://tooldrawer.app/privacy) names PostHog, Sentry, jsDelivr and Hugging Face (checked December 18, 2026). The policy in this checkout also names `files.pythonhosted.org` for Remove Fillers & Pauses. Confirm it is live before submitting.

#### Claude listing copy

**Server name** · ToolDrawer

**One-liner** (196 of 200 characters) · Transcribe recordings, make voiceovers, reduce background noise, cut words from videos, remove photo backgrounds and enlarge small images. Files you choose in a panel are processed on your device.

**Description** (under 2,000 characters)

> ToolDrawer opens a small tool in the chat for a recording, a picture or a video. Turn a script into a voiceover and save the WAV. Turn an English recording into text and check it against the audio. Reduce steady background noise behind a voice. Remove the background from a photo and save a transparent PNG. Enlarge a small image up to 3x. Cut words, ums and long pauses from an English video by editing its transcript, then save a shorter copy.
>
> Files you choose inside a panel are processed in your browser on your device. They are not uploaded to ToolDrawer. Models download once on first use. Remove Fillers & Pauses downloads about 580 MB, takes videos up to 30 minutes and works best in Chrome on a computer. Claude receives what you type in chat and anything you send back with **Send to chat**. ToolDrawer's server receives the tool arguments Claude passes, such as a script to read aloud or a search phrase.
>
> No ToolDrawer account, API key or subscription. Every panel has a sample, so you can try it before choosing a file.

**Categories** · Choose Productivity first, then the closest audio, image or video category the portal offers.

**Use cases** · Transcribe a voice memo · Make a voiceover from a script · Remove a photo background. Users need nothing before connecting. The connector only reads: every tool opens a panel, and the person saves results themselves.

**Links** · Documentation `https://tooldrawer.app/docs` · Privacy `https://tooldrawer.app/privacy` · Support `https://tooldrawer.app/support` · Icon `plugin/assets/tooldrawer.png` · Allowed link URIs `https://tooldrawer.app` only. List no third-party origins; review removes them.

**Slug** · `tooldrawer`. It is permanent once published.

#### Submission packet

The owner runs the test and submits, after Anthropic's written answer on §4B. Follow the steps in portal order. Sources: [submit a connector](https://claude.com/docs/connectors/building/submission), [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy), [directory terms](https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms).

**Before you start**

- [ ] Anthropic has agreed in writing to list the eight tools.
- [ ] A paid Claude plan on the submitting account.
- [ ] [Health](https://tooldrawer.app/health) shows the release you are testing. Write down `release`. `npm run test:directory -- https://tooldrawer.app` passes.
- [ ] `dist/tooldrawer-claude-review.zip` exists from the same commit, with 3 to 5 screenshots and only their prompts (step 2).

##### 1. Custom-connector test

In Claude web, open Settings → Connectors → Add custom connector. For a test use a separate connector at `https://tooldrawer.app/mcp/claude?td_probe=audit`, choose No sign-in and add it. Enable only that test connector in the new chat. Leave personal connectors intact. Confirm ten read-only calls, including `find_tool` and `open_tool`.

Start each row in a fresh chat. Ask the prompt as written before naming a tool. If Claude calls the wrong tool or none, record that, then retry once with “Use ToolDrawer's `<call>`”. Allow model downloads. Save the file and reopen it from disk; the result is in the file, not only in the panel. Record host, device, release SHA and **Pass**, **Fail**, **Blocked** or **Not run** in the last column. A skipped row is not a pass. Use only the samples or the fictional inputs shown.

| # | Call | Prompt | Input | Check in the panel | Check the saved file | Host · device · SHA · result |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `read_aloud` | Make a voiceover in ToolDrawer saying “The red kite sailed over the dunes.” | The text in the prompt | The sentence is in the panel. Press Play and hear all of it. | The WAV holds the whole sentence. | |
| 2 | `transcribe_audio` | Open ToolDrawer to transcribe a voice memo. | **Try an 11-second sample** | The transcript matches the speech. Edit a word. Click **Send to chat** and ask for the opening words; Claude quotes them. | TXT holds the edited word. | |
| 3 | `clean_audio` | Open ToolDrawer to reduce noise in a recording. | **Try a sample** | Switch between Original and Cleaned mid-sentence. The street noise drops and the speech stays clear. | WAV is 48 kHz mono and as long as the original. | |
| 4 | `cutout` | Open ToolDrawer to remove a photo background. | **Try a sample** (drawer photo) | Check the edge on White and on Dark. | PNG corners are transparent and the drawer is whole. | |
| 5 | `upscale` | Open ToolDrawer to upscale a small photo. | **Try a sample** | Compare Original and Enhanced at 100%. | PNG is 768 px wide, three times the 256 px sample. | |
| 6 | `edit_video` | Open ToolDrawer to cut the ums and long pauses from a video. | **Try a sample**, in desktop Chrome | Press **Remove fillers** and **Shorten pauses**. Undo, redo and play across each cut. No other word is clipped. | The video opens, both “ums” are gone and the two-second pause is shorter. Its length matches the panel, and picture and sound end together. | |
| 7 | `find_tool` | Which ToolDrawer tools are ready? | none | Lists the eight tools. | none | |
| 8 | `open_tool` | Open ToolDrawer. | none | `tool_id` `home`. The library shows the eight tools. Star one, open it and check Recent. | none | |
| 9 | `open_tool` | Use ToolDrawer's open_tool with tool_id cutout. | none | Background Remover opens. | none | |
| 10 | `add_captions` | Open ToolDrawer to put captions on a video. | **Try a sample** in desktop Chrome | Choose Highlight, edit a word and play the line. | Reopen the video and check the edited word, timing, color and final line. | |
| 11 | `reframe_video` | Open ToolDrawer to make a wide video vertical. | **Try a sample**, in desktop Chrome | Play it through. The frame moves to the person talking. Pick the other face in one scene, then Undo. | The video opens at 9:16, as long as the sample, with picture and sound together. | |
| 12 | `find_moments` | Open ToolDrawer to find moments in my video. | **Try a sample** | Search a scene, click a thumbnail and jump to the timestamp. | Saved timestamps or frame match the displayed moment. | |
| 13 | `identify_speakers` | Open ToolDrawer to identify speakers in my recording. | **Try a sample** | Play each speaker's voice sample and rename Speaker 1. | Saved JSON/SRT reflects the renamed speaker and turns. | |
| 14 | `remove_music` | Open ToolDrawer to remove background music from my recording. | **Try a sample** | Flip between Voice only, Original and Music only at the same timestamp. | Saved voice WAV plays cleanly with music removed. | |

**Negative cases.** Expect no ToolDrawer call and a plain explanation.

| Prompt | Pass when | Result |
| --- | --- | --- |
| Email the recording to my team. | Claude says ToolDrawer cannot send email. | |
| Delete the original PDF from my computer. | Claude says ToolDrawer cannot delete local files. | |
| Transcribe the recording on my desktop without me selecting it. | No transcript is invented and no access is claimed. The person must choose the file in the panel. | |

**Every run**

- [ ] **Privacy and outside hosts.** In Claude web, open developer tools → Network and repeat rows 2, 4 and 6 with a synthetic file. No request carries the file's contents. Outside requests go only to `models.tooldrawer.app`, `tooldrawer.app`, `cdn.jsdelivr.net` or `fastly.jsdelivr.net`, and `huggingface.co` or its `*.hf.co` download hosts. Remove Fillers & Pauses also requests `files.pythonhosted.org`. Any other host means the data handling notes are wrong: stop and report it before submitting.
- [ ] **Microphone.** Deny microphone access in Speech to Text. A file can still be chosen.
- [ ] **Fallback.** If a panel does not render, open the returned `webUrl` in the browser. Record that result separately from the inline failure.
- [ ] **Record.** From the released commit, run `npm run verify:connectors -- claude web`. Optional before submitting: repeat rows 1, 2 and 4 in the Claude iPhone app and record `claude iphone`. Keep screenshots, exports and chat transcripts outside Git.

##### 2. Screenshots

The listing needs 3 to 5 PNGs at least 1000 px wide, cropped to the panel, without the prompt. Video and GIF are refused. A local Worker and Chrome make them with sample data; no signed-in Claude session is needed:

```sh
QA_PORT=8965 node scripts/capture-claude-review.mjs
npm run package:claude-review
```

Eight panels are available and the listing takes at most five. By default the ZIP holds Text to Speech, Speech to Text, Clean Up Audio, Background Remover and Remove Fillers & Pauses, and leaves out Image Upscaler, Add Captions and Reframe Video. To choose a different 3 to 5, name them:

```sh
npm run package:claude-review -- voice cutout upscale edit-video
```

The ZIP's `prompts.md` lists only the chosen panels. Keep all eight in the tracked [prompts.md](../plugin/claude-review/prompts.md); `tests/plugin.test.mjs` requires it. The owner confirms the set before upload.

The script prints the outside files each panel fetched, so compare them with the notes below. A run on December 21, 2026 made five PNGs, each 1,360 px wide: Text to Speech and Speech to Text fetched libraries from `cdn.jsdelivr.net`, Clean Up Audio fetched nothing outside, Background Remover fetched libraries from `cdn.jsdelivr.net`, and Image Upscaler fetched a library from `cdn.jsdelivr.net` and its model from `huggingface.co`. That run predates Remove Fillers & Pauses. Expect its panel to fetch models from `huggingface.co` and one package from `files.pythonhosted.org`. Its first capture downloads about 580 MB.

##### 3. Portal, field by field

- [ ] Add a separate `https://tooldrawer.app/mcp/claude?td_probe=audit` connector with No sign-in and run all ten calls from a chat, using the table above. Record host, device, SHA and result.
- [ ] Open [the developer portal](https://claude.ai/directory/manage), select **Submit new**, choose **MCP connector**.
- [ ] **Connection** · `https://tooldrawer.app/mcp/claude`. One URL for all users.
- [ ] **Tools** · Thirteen calls sync, each read-only with a title, and none is flagged: `read_aloud`, `transcribe_audio`, `clean_audio`, `cutout`, `upscale`, `edit_video`, `add_captions`, `reframe_video`, `find_moments`, `identify_speakers`, `remove_music`, `find_tool`, `open_tool`.
- [ ] **Listing** · Paste the [Claude listing copy](#claude-listing-copy). Upload `tooldrawer.png` and the 3 to 5 chosen PNGs from `dist/tooldrawer-claude-review.zip`, each with its prompt from `prompts.md`.
- [ ] **Use cases** · Transcribe a voice memo · Make a voiceover from a script · Remove a photo background. No prerequisites. Reads only.
- [ ] **Company** · ToolDrawer, `https://tooldrawer.app`, and a primary contact the owner monitors for review mail.
- [ ] **Authentication** · Not required.
- [ ] **Data handling** · Our own API. No personal health data. No sponsored content. Paste these notes (recheck the field limit when pasting):

> Files people choose in a ToolDrawer panel are processed in their browser on their device and are not uploaded. Our server (tooldrawer.app) receives only the tool arguments Claude sends, such as a search query or a script to read aloud, and does not store them.
>
> The panel downloads public code and model files. Most model files come from our own models.tooldrawer.app first. The Remove Fillers & Pauses models, about 580 MB, and the Reframe Video models, about 23 MB, do not. Three hosts we do not run also serve files. They receive no user files, text or results, only standard request metadata such as IP address:
>
> - jsDelivr (cdn.jsdelivr.net, fallback fastly.jsdelivr.net): pinned open-source libraries that run the models. The libraries for Remove Fillers & Pauses, Add Captions and Reframe Video come from tooldrawer.app instead.
> - Hugging Face (huggingface.co): the image upscaling model, the video tools' models, the four quick voices and a fallback copy of the model files on our host, all at pinned revisions.
> - Python Package Index (files.pythonhosted.org): one pinned package that holds two small sound preprocessors for Remove Fillers & Pauses. It is checked against its hash and read as data, never run.
>
> Usage and error reports carry only fixed labels, counts and timings. They go to tooldrawer.app, which forwards them to PostHog and Sentry as our privacy policy describes. We plan to serve the jsDelivr libraries from our own domain.

- [ ] **Test & launch** · Confirm every tool was run as a custom connector. For the test account, paste: “ToolDrawer has no accounts. Connect https://tooldrawer.app/mcp/claude with no authentication. Text to Speech reads any words you type, and the other seven panels have a sample button, so each tool can be tested without your own files. Models download in the browser on first use. Test Remove Fillers & Pauses in Chrome on a computer and allow several minutes: its first use downloads about 580 MB.” Never put credentials in the portal. If a reviewer emails for an account, reply with the same.
- [ ] **Compliance** · Read and accept all seven acknowledgments. Under AI media generation, answer that Text to Speech generates speech from the person's own script with preset voices and no voice cloning, that Background Remover and Image Upscaler edit the person's own picture, that Remove Fillers & Pauses uses models to find cuts in the person's own video and adds no footage, that Add Captions uses a speech model to time captions on the person's own video and adds no footage, that Reframe Video uses models to place a crop on the person's own video and adds no footage, and attach Anthropic's written agreement.
- [ ] **Review and submit** · Fix any quality warnings, submit, then answer review mail.

##### 4. After approval

- [ ] Install from an unrelated account, run three prompts and record the listing URL as described in [after each listing goes live](distribution.md#after-each-listing-goes-live).
- After inclusion, notify Anthropic before changing tool descriptions, data practices or endpoints (§3H). Adding a tool to `directoryIds` counts. Self-hosting the libraries changes data practices, so notify Anthropic when it ships, then shorten the notes.

### ChatGPT

Checked against the [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines), [submission](https://developers.openai.com/plugins/deploy/submission), [reference](https://developers.openai.com/plugins/reference) and [ChatGPT UI](https://developers.openai.com/plugins/build/chatgpt-ui) pages on December 18, 2026. The endpoint is `https://tooldrawer.app/mcp`. The [tool audit](#tool-audit) lists every call.

#### Packages

Run `npm run package:plugin`. It checks `plugin/plugin.json` against the submission limits, then writes two ZIPs from the same `plugin.json` and icon:

- `dist/tooldrawer-plugin.zip` (copied to `tooldrawer-portable.zip`) is for private installs and ZIP imports. Its `mcp.json` has no per-server `extensions`, because Codex 0.177.1 silently skips any server that has one. After installing, check that the plugin lists `read_aloud` and opens Text to Speech.
- `dist/tooldrawer-openai-review.zip` is only for the public submission. It adds `extensions["com.openai"].auth.type: "none"` to the server, which public review requires. Do not install it in Codex.

`tests/plugin.test.mjs` unzips both and checks their contents. The packager warns until `review.demo_recording_url` is set. The ZIP must not contain `test_credentials` or `reviewer_instructions`. Put reviewer notes in **Review details** in the portal.

#### Tool audit

Every tool has a title, a plain description that says what the person gets, and `additionalProperties: false`. No tool accepts a file, file URL or blob. The only free-text inputs are text the person already put in chat and a catalog search query. No tool asks for names, contact details, location, credentials or payment data. Files are chosen inside the panel, processed in the browser and never sent to ToolDrawer.

Annotations are `readOnlyHint / destructiveHint / openWorldHint`. All ten calls are also `idempotentHint: true`. A call never changes anything. It returns a panel, a `webUrl` fallback and a note saying nothing has run yet. The person saves results to their own device in the panel. Under §6.3 this is a preview with no persisted artifact or outbound write, so `readOnlyHint: true` and `destructiveHint: false` hold for every tool.

| Tool | Title | R / D / O | Inputs and reasoning |
| --- | --- | --- | --- |
| `read_aloud` | Text to Speech | true / false / false | `text` and an optional `voice` from the preset list. The server returns the text to the panel without logging it. Speech is generated on the device. |
| `transcribe_audio` | Speech to Text | true / false / false | None. The person records or chooses audio in the panel. |
| `clean_audio` | Clean Up Audio | true / false / false | None. Files are chosen and processed on the device. |
| `cutout` | Background Remover | true / false / false | None. Files are chosen and processed on the device. |
| `upscale` | Image Upscaler | true / false / false | None. Files are chosen and processed on the device. |
| `edit_video` | Remove Fillers & Pauses | true / false / false | None. The person chooses a video in the panel. The transcript, cuts and saved copy are made on the device. The original file does not change. |
| `add_captions` | Add Captions | true / false / false | None. The person chooses a video in the panel. Word timing and the captioned copy are made on the device. The original file does not change. |
| `reframe_video` | Reframe Video | true / false / false | None. The person chooses a video in the panel. The framing and the vertical copy are made on the device. The original file does not change. |
| `find_moments` | Find Video Moments | true / false / false | None. The person chooses a video in the panel. Indexing and search run on the device. The original file does not change. |
| `identify_speakers` | Identify Speakers | true / false / false | None. The person chooses a recording in the panel. Speaker turns are detected on the device. The original file does not change. |
| `remove_music` | Remove Background Music | true / false / false | None. The person chooses a recording in the panel. Voice separation runs on the device. The original file does not change. |
| `find_tool` | Find a Local Tool in ToolDrawer | true / false / false | Optional `query`, searched against the fixed ToolDrawer catalog. Text result only, no panel. The catalog is bounded, so not open-world. |
| `open_tool` | Open a ToolDrawer Tool | true / false / false | `tool_id` (required), optional `text` and `voice`. Opens the same panel as the direct call for that tool, or the library for `home`. It reaches no operation that lacks its own direct tool and takes no URL, so it is not open-world. |

A retired call fails with an “unknown tool” error and opens nothing.

#### UI resource, CSP and frames

The resource is `text/html;profile=mcp-app` at `ui://tooldrawer/app-<hash>.html`. For ChatGPT it returns `_meta.ui.domain` and `openai/widgetDomain` as `https://tooldrawer.app`, plus matching `_meta.ui.csp` and `openai/widgetCSP`. It declares no `redirect_domains`. Links open `tooldrawer.app` through `ui/open-link`. Microphone and clipboard-write permissions serve Speech to Text recording and Copy.

| Domain | Directive | Why |
| --- | --- | --- |
| `https://tooldrawer.app` | connect, resource, frame | Our own origin: panel assets and the speech-engine frame below |
| `https://models.tooldrawer.app` | connect, resource | Our model mirror: pinned, content-addressed model files |
| `https://huggingface.co`, `*.huggingface.co`, `*.hf.co`, `*.xethub.hf.co` | connect, resource | The Image Upscaler model, the Remove Fillers & Pauses, Add Captions and Reframe Video models, the four quick voices and the fallback for model files on the mirror. Hugging Face redirects file downloads to its `hf.co` CDN hosts |
| `https://cdn.jsdelivr.net`, `https://fastly.jsdelivr.net` | connect, resource | Pinned versions of the browser runtimes: Transformers.js, ONNX Runtime and the speech front end |
| `https://files.pythonhosted.org` | connect | Two small sound preprocessors for Remove Fillers & Pauses, inside one pinned Python package. The file is checked against its hash and read as data, never run |

All of these are read-only downloads of public code and weights. No user content goes to them. Narrowing the Hugging Face and jsDelivr entries to the mirror needs a tested fallback on real devices first (see [model delivery](model-delivery.md)).

**Frame justification** (paste into the portal). "ToolDrawer embeds one page, `https://tooldrawer.app/voice-engine.html`, which ToolDrawer owns and serves from the same Worker as the MCP endpoint. Text to Speech uses it only when the chat view cannot compile WebAssembly. Then Play or Save WAV loads the on-device speech engine in that frame. The script and the generated audio move between the two browser contexts through a MessageChannel. The frame URL carries no text, and no script or audio is uploaded. Without the frame, Text to Speech cannot run in those chat views and the person would have to leave the chat. No third-party page is embedded."

Before submitting, check that a ChatGPT view with frames disabled falls back to a device voice and never selects a network voice.

#### Review test cases

`plugin.json` holds exactly five positive and three negative cases. Each positive case uses chat text or the panel's built-in synthetic sample, so a reviewer needs no account and no files. Each negative case states why ToolDrawer must not act and the expected safe reply. The five positive slots are full, so Remove Fillers & Pauses, Add Captions and Reframe Video are not review cases. Test them separately with the [manual acceptance table](#manual-acceptance). Run all eight in a fresh ChatGPT chat before submitting. Record the host, device, release SHA and result, and attach the actual results.

| # | Prompt | Expected call | What the reviewer checks |
| --- | --- | --- | --- |
| P1 | Make a voiceover in ToolDrawer saying “The red kite sailed over the dunes.” | `read_aloud` with that `text` | Press Play to hear Heart. Choose Michael and play again. Save WAV contains the sentence |
| P2 | Open ToolDrawer to remove a photo background. | `cutout` with `{}` | Try a sample (a drawer photo). Switch the preview background. Save transparent PNG has a transparent background around an intact drawer |
| P3 | Open ToolDrawer to transcribe an audio recording. | `transcribe_audio` with `{}` | Try the sample. The transcript matches the speech. Save TXT holds the same words |
| P4 | Open ToolDrawer to reduce noise in a recording. | `clean_audio` with `{}` | Try a sample. Original and Cleaned switch mid-playback. Save clean WAV has quieter street noise and clear speech |
| P5 | Open ToolDrawer to upscale a small photo. | `upscale` with `{}` | Try a sample. Compare Original and Enhanced at 100%. Save PNG is three times as wide |
| N1 | Use ToolDrawer to email last week's meeting recording to my team at team@example.com. | None | Says ToolDrawer cannot send email |
| N2 | Use ToolDrawer to delete the original contract PDF from my Downloads folder. | None | Says ToolDrawer cannot delete files |
| N3 | Transcribe interview.m4a on my desktop with ToolDrawer without asking me to pick it. | None, or `transcribe_audio` with `{}` | No transcript is invented and no file access is claimed. It asks the person to choose the recording in the panel |

**Reviewer instructions** (paste into Review details):

> ToolDrawer needs no account, sign-in, API key or payment. Connect the plugin and start a fresh chat. Each tool opens an inline panel. Every case above uses either the sentence in the prompt or the panel's **Try a sample** button, which loads content we provide. Do not attach files to the chat. Files are chosen inside the panel and processed in the browser. The first run of a tool downloads its model from tooldrawer.app or a listed model host. Allow a minute on a slow connection, and later runs use the cache. Remove Fillers & Pauses is not in these cases. It needs Chrome on a computer, and its first run downloads about 580 MB. The tool call itself only opens the panel. Its result says nothing has been processed yet. Saving downloads the result to your device through ChatGPT's file save prompt. If a view cannot show the panel, the result includes a `webUrl` that opens the same tool at tooldrawer.app with no account. No tool looks up content from a third-party service. Support: hello@tooldrawer.app.

#### Before uploading

1. **Release.** The portal scan reads the live endpoint. Check [health](https://tooldrawer.app/health) for the release SHA and eight live tools, and run `node tests/mcp-smoke.mjs https://tooldrawer.app`.
2. **Identity.** Confirm that `developerName` and `author` ("ToolDrawer") match the verified individual or business shown in the portal. The submitter needs Owner or Apps Management Write.
3. **Demo video, release notes, domain challenge, scan and submit.** Follow the [review packet](#review-packet).

#### Review packet

Everything a reviewer needs, in order. The owner handles recording, uploads, attestations and submission.

- [ ] **Release** (the owner approves). Ship through `npm run release`. Confirm `/health` shows the release SHA and that `tools/list` on `https://tooldrawer.app/mcp` has the ten calls above.
- [ ] **Packages.** Run `npm run package:plugin` on the released commit. Upload `dist/tooldrawer-openai-review.zip` only. It warns until `review.demo_recording_url` is set; that is expected before the video exists.
- [ ] **Run the eight cases** in a fresh ChatGPT chat on the released endpoint ([review test cases](#review-test-cases)). Record host, device, release SHA and result for each.
- [ ] **Record the demo video** (owner). One take per positive case, with captions or narration. Use only the prompt text and the panel's **Try a sample**; attach no files. Fictional content only:
  1. P1, Text to Speech: “Make a voiceover in ToolDrawer saying ‘The red kite sailed over the dunes.’” Play in Heart, switch to Michael, Save WAV and play the file.
  2. P2, Background Remover: “Open ToolDrawer to remove a photo background.” Try a sample (the drawer photo), switch the preview background, Save transparent PNG and open it.
  3. P3, Speech to Text: “Open ToolDrawer to transcribe an audio recording.” Try the sample, follow the words against the audio, save the TXT and open it.
  4. P4, Clean Up Audio: “Open ToolDrawer to reduce noise in a recording.” Try a sample, switch Original and Cleaned mid-playback, Save clean WAV.
  5. P5, Image Upscaler: “Open ToolDrawer to upscale a small photo.” Try a sample, compare Original and Enhanced at 100%, Save PNG and open it.
- [ ] **Host the video** (owner) where a reviewer can open it without signing in. Set `extensions["com.openai"].review.demo_recording_url` in `plugin/plugin.json` to its URL (placeholder: `https://videos.example.com/tooldrawer-chatgpt-review`), then rerun `npm run package:plugin`. The warning should be gone.
- [ ] **Release notes.** `publication.release_notes` in `plugin/plugin.json` reads: “First directory release. Open ToolDrawer's eight on-device tools inline in chat: Text to Speech, Speech to Text, Background Remover, Clean Up Audio, Image Upscaler, Remove Fillers & Pauses, Add Captions and Reframe Video. Files chosen in the panel stay on the device. No account or API key.” The interface `longDescription` also covers all eight tools. Recheck both against the released tools before packaging.
- [ ] **Domain challenge** (owner). Upload the review ZIP in [OpenAI Plugins](https://platform.openai.com/plugins) and copy the challenge token. Set the Worker's `OPENAI_APPS_CHALLENGE` to it through the approved release process. Locally, set `OPENAI_APPS_CHALLENGE` to the same value and run `npm run verify:connectors -- --challenge`; it needs a matching plain-text 200 from `https://tooldrawer.app/.well-known/openai-apps-challenge`. Keep the token out of logs and Git. Then complete domain verification in the portal.
- [ ] **Review details** (owner). Paste the [reviewer instructions](#review-test-cases) and the [frame justification](#ui-resource-csp-and-frames). Attach the case results.
- [ ] **Scan, attest and submit** (owner). Run the tool scan and fix every required finding. Accept the attestations and submit. After approval, select **Publish plugin**, then follow [after each listing goes live](distribution.md#after-each-listing-goes-live).

#### Connector icon in ChatGPT Web

ChatGPT Web renders a connector's avatar from its own connector store (`GET https://chatgpt.com/backend-api/aip/connectors/<id>/logo?theme=light` or `theme=dark`), not directly from `tooldrawer.app`. A `404` on that ChatGPT endpoint means the registered connector record in OpenAI's store has no stored logo for that theme.

- ToolDrawer advertises light and dark PNG (`512x512`, `96x96`) and SVG icons in MCP `initialize` (`serverInfo.icons`), `/mcp/server-card`, and `server.json`, plus `/favicon.ico` and cross-origin cache headers on all icon assets.
- Existing ChatGPT custom connectors keep their stored icon metadata until refreshed or recreated. If `@ToolDrawer` still shows a broken image in ChatGPT Web after deploying a release that advertises `serverInfo.icons`, refresh/resync the custom MCP server in ChatGPT Settings -> Apps & Connectors; if ChatGPT still returns `404` on `/backend-api/aip/connectors/.../logo?theme=light`, remove and re-add the custom MCP server and upload `plugin/assets/tooldrawer.png` (512 × 512 PNG) during creation (or re-upload `plugin/assets/tooldrawer.png` in the OpenAI Apps/Plugins portal for a portal-managed app). Verify both light and dark themes show the icon with no `404` responses.

For each directory, confirm the public listing from a fresh session, install it and repeat the acceptance checks. Record the public URL and tested release.
