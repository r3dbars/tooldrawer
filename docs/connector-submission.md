# ToolDrawer directory submission

In this checkout, the full endpoint (`/mcp`) lists **13 read-only calls** (the [11 media tools](../README.md#tool-reference) plus `find_tool` and `open_tool`). The focused Claude endpoint (`/mcp/claude`) lists **3 read-only calls**: Speech to Text (`transcribe_audio`) plus the two helpers. `find_tool` returns catalog results without opening a panel. `open_tool` opens a tool by ID or the library with `home`. Neither helper adds a tool to the library.

Official guidance was last checked on December 18, 2026. Earlier captures and test results apply only to the builds they covered. This guide records no signed-in acceptance, submission, approval or publication for the current catalog. Before submitting, verify the released commit, [published schemas](https://tooldrawer.app/tools.json) and both endpoints, then complete the checks below. See [distribution](distribution.md) for other listings.

## Listing copy

**ToolDrawer** · Productivity

**Short description** · Audio, photo and video tools

Turn a script into a downloadable voiceover, reduce background noise in a recording or save a product photo as a transparent PNG. No ToolDrawer account or subscription required.

Choose files inside ToolDrawer to process them on your device. Models download on first use. Your chat provider receives what you put in chat. ToolDrawer’s remote server receives tool arguments, including text sent for narration. Where available, **Send to chat** shares results with your assistant.

**Connection** · `https://tooldrawer.app/mcp` · Streamable HTTP · No ToolDrawer account, API key or sign-in

[Website](https://tooldrawer.app/) · [Guide](https://tooldrawer.app/docs) · [Support](https://tooldrawer.app/support) · hello@tooldrawer.app · [Privacy](https://tooldrawer.app/privacy) · [Terms](https://tooldrawer.app/terms)

## Two connector URLs

How tools are exposed, the snapshot and the panel budget are in [adding a tool to MCP](mcp-tools.md).

Use `https://tooldrawer.app/mcp` for general setup and ChatGPT review. Use `https://tooldrawer.app/mcp/claude` for Claude directory review: it offers [only Speech to Text](#claude). Each edition lists one shared UI resource. Expect `ui://tooldrawer/app-<hash>.html` on the full endpoint and `ui://tooldrawer/claude-<hash>.html` on the focused endpoint. On `/mcp`, 12 calls point to its resource (11 direct calls plus `open_tool`). On `/mcp/claude`, two calls point to its resource (`transcribe_audio` and `open_tool`). Check the [edition IDs](../src/edition.js) and [hosted calls](../src/worker/mcp.js) when the catalog changes.

Ask “Open ToolDrawer” to exercise `open_tool` with `tool_id` set to `home`. Star a tool, open it, try the sample, select the ToolDrawer logo and inspect Recent. Under Device & privacy, verify the diagnostic summary excludes names, content and URLs. Check support mail delivery from a different sender. Forwarding alone does not configure replies from the support address.

## Sharing before directory approval

Send [ChatGPT setup](https://tooldrawer.app/install#chatgpt) or [Claude setup](https://tooldrawer.app/install#claude). Claude supports a [prefilled connector form](https://claude.com/docs/connectors/building/directory-vs-custom). In ChatGPT, use the [web setup flow](https://developers.openai.com/api/docs/guides/custom-mcp-server). A personal plugin URL is private. [Workspace sharing and ZIP imports](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt) have different limits. A ZIP import makes a separate copy. Only replace a setup link with a public listing after publication and a successful install from an unrelated account. To switch, set the listing URL in `DIRECTORY_LISTINGS` in [src/connectors.js](../src/connectors.js). See [demos and onboarding](demos/README.md#switching-to-directory-links).

Check each step separately. A plugin mention confirms selection. An `open_tool` call confirms that the chat can invoke the server. Search and tool cards confirm that the host rendered the returned panel. A playable export confirms local processing. If the call is missing, check install status, server settings and the tool list. If the panel opens but the model fails to load, check runtime and model downloads before asking the recipient to reinstall.

## Manual acceptance

After a web release, check both anonymous endpoints with `node tests/mcp-smoke.mjs https://tooldrawer.app`. Then run `npm run test:directory -- https://tooldrawer.app` and follow the [directory acceptance checklist](directory-acceptance.md#signed-in-checklist). Use the [signed-in checks](host-acceptance.md#signed-in-checks) for Claude, ChatGPT and Grok Bot on each target. Run `npm run verify:connectors -- --status` from the released commit to review results. A website release tag covers health and MCP smoke checks only.

For OpenAI submission, set `OPENAI_APPS_CHALLENGE` in the local environment to the current portal value and run `npm run verify:connectors -- --challenge`. This read-only check requires a matching plain-text 200. Keep the value out of logs and Git.

1. Check [health](https://tooldrawer.app/health) for the intended `release`, 11 IDs in `catalog.live` and 13 full-edition names in `tools`. Compare `tools/list` on **each** endpoint with the [call table](#tool-audit): 13 calls on `/mcp`, 3 on `/mcp/claude`.
2. In an authorized workspace, use only the [audit connector for that edition](directory-acceptance.md#before-you-start). In [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), choose Connectors → Add custom connector → No sign-in, then enable ToolDrawer in chat. In [ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt), choose Plugins → + → Add custom MCP server → No authentication. Review permissions, create and install the plugin, then select it with `@`.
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
| Find Video Moments · `find_moments` | Open ToolDrawer to find key moments in a video. | Search the sample for a red shoe. Select a matching thumbnail, then reopen the saved frame and check that it shows the shoe. |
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

**Submit only `https://tooldrawer.app/mcp/claude`. It offers one tool, Speech to Text**, plus `find_tool` and `open_tool`: three calls, all with titles, `readOnlyHint: true` and `openWorldHint: false`. [tests/directory-edition.test.mjs](../tests/directory-edition.test.mjs) fails if another tool is added. This packet is ready for Justin's review. Do not submit to Anthropic from this change.

Policy checked December 21, 2026. [Anthropic's directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy), §4B, leaves out software that uses AI models to generate images, video or audio, and image-editing models, unless Anthropic agrees in writing. It names text to speech and image editing. The one exception is image software used only for design assets such as slides, diagrams and logos.

| Tool | Under §4B | In the Claude edition |
| --- | --- | --- |
| Speech to Text | Reads audio and writes text. Generates no media | Yes |
| Text to Speech | Text-to-speech is named in 4B(b) | No |
| Background Remover | Image editing is named in 4B(c) | No |
| Image Upscaler | Image editing is named in 4B(c), and the model draws new pixels | No |
| Clean Up Audio | Our reading, not a named case: a model filters the person's recording and a new audio file comes out | No, until Anthropic says it is fine |
| Remove Fillers & Pauses | Uses models to find cuts, then saves a shorter copy of the person's own video | No |
| Add Captions | Uses a speech model to burn captions onto the person's own video | No |
| Reframe Video | Uses models to place a crop, then saves a vertical copy of the person's own video | No |
| Find Video Moments | Indexes the person's own video with vision-language embeddings | No |
| Identify Speakers | Labels turns in the person's own recording | No |
| Remove Background Music | Separates voice from music in the person's own file | No |

All 11 media tools stay on `https://tooldrawer.app/mcp`, which anyone can add to Claude as a custom connector. The directory policy covers the listing.

**Ask Anthropic before adding the others.** The policy does not say how to request written permission. The [submission guide](https://claude.com/docs/connectors/building/submission) gives `mcp-review@anthropic.com` for escalations. Draft, not sent:

> Subject: ToolDrawer and directory policy §4B
>
> Hi. We're preparing a connector called ToolDrawer. Its tools open a panel where the person picks their own file, and a small open model runs in their browser. We plan to submit Speech to Text first at https://tooldrawer.app/mcp/claude.
>
> Could you tell us whether §4B rules out any of these, or whether you'd allow them in writing?
>
> 1. Clean Up Audio: reduces background noise in the person's own recording. It adds no speech or music.
> 2. Background Remover: cuts the background out of the person's own photo and saves a transparent PNG.
> 3. Image Upscaler: enlarges the person's own small image up to 4×.
> 4. Text to Speech: reads the person's script in one of eight stock voices. No voice cloning.
> 5. Remove Fillers & Pauses: cuts ums and long pauses from the person's own English video.
> 6. Add Captions: burns captions onto the person's own video.
> 7. Reframe Video: crops the person's own wide video to 9:16.
> 8. Find Video Moments: finds scenes inside the person's own video.
> 9. Identify Speakers: labels who spoke when in the person's own recording.
> 10. Remove Background Music: separates voice from music in the person's own file.
>
> Thanks. We'll leave all ten out of the listing until we hear from you.

#### Claude edition compliance

The MCP server calls no third-party API. Transcription runs in the panel on the person's device. The panel downloads code and model files:

| What | From | Fallback |
| --- | --- | --- |
| Moonshine Tiny speech model | `models.tooldrawer.app` | Hugging Face |
| Transformers.js 4.3.2 and the ONNX Runtime build it pins | `cdn.jsdelivr.net` | `fastly.jsdelivr.net` |

Neither outside host receives audio, transcripts or filenames. They see standard request metadata such as IP address. The owner decided on December 18, 2026 to disclose outside downloads now and self-host them later.

**Known leftover.** Speech to Text and Text to Speech share one worker, so the focused HTML still contains narration loading code (Kokoro) that no focused panel or call reaches. Shared labels and job names for the other media tools also remain. The build leaves out the narration panel, the two smaller voices and the audio, image and video tool modules. Splitting the shared worker would remove the rest. A reviewer who reads the HTML will see it, so the notes below say so.

The focused panel's CSP still allows `tooldrawer.app`, `models.tooldrawer.app`, `cdn.jsdelivr.net`, `fastly.jsdelivr.net`, `huggingface.co`, `*.huggingface.co`, `*.hf.co`, `*.xethub.hf.co` and `files.pythonhosted.org` (connect only). Speech to Text does not fetch PyPI. [tests/mcp-smoke.mjs](../tests/mcp-smoke.mjs) and [tests/directory-acceptance.mjs](../tests/directory-acceptance.mjs) check the calls, annotations and schemas.

Telemetry is first-party: the panel reports only to `tooldrawer.app`, and the Worker forwards fixed labels to PostHog when `APP_METRICS` is on and error categories to Sentry. The live [privacy policy](https://tooldrawer.app/privacy) names PostHog, Sentry, jsDelivr and Hugging Face (checked December 18, 2026).

#### Claude listing copy

**Server name** · ToolDrawer

**One-liner** (118 of 200 characters) · Turn an English voice memo or recording into text you can check against the audio. The recording stays on your device.

**Description** (under 2,000 characters)

> ToolDrawer opens a Speech to Text panel in the chat. Choose an English voice memo, interview or video, or record with your microphone. Play the original beside the transcript, fix any wrong words, then copy the text, save it as TXT or send it to the chat.
>
> The recording you choose is processed in your browser on your device. It is not uploaded to ToolDrawer. The speech model downloads once, about 21 MB, on first use. Claude receives what you type in chat and any transcript you send with **Send to chat**. ToolDrawer's server receives the tool arguments Claude passes, such as a search phrase.
>
> No ToolDrawer account, API key or subscription. An 11-second sample lets you try it before choosing a file. Transcripts can contain mistakes, so check names and numbers against the recording.

**Categories** · Productivity.

**Use cases** · Transcribe a voice memo · Turn an interview into text · Pull the words from a video. Users need nothing before connecting. The connector only reads: a call opens a panel, and the person saves the result.

**Links** · Documentation `https://tooldrawer.app/docs` · Privacy `https://tooldrawer.app/privacy` · Support `https://tooldrawer.app/support` · Icon `plugin/assets/tooldrawer.png` · Allowed link URIs `https://tooldrawer.app` only. List no third-party origins; review removes them.

**Slug** · `tooldrawer`. It is permanent once published.

#### Submission packet

The owner tests and submits. Follow the steps in portal order. Sources: [submit a connector](https://claude.com/docs/connectors/building/submission), [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy), [directory terms](https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms). This checkout does not submit.

**Before you start**

- [ ] The release with the Speech to Text edition is live. `npm run test:directory -- https://tooldrawer.app` passes from the released commit. **The portal scans the live server and can list it automatically, so do not submit while production still offers other tools on `/mcp/claude`.**
- [ ] [Health](https://tooldrawer.app/health) shows that release. Write down `release`.
- [ ] A paid Claude plan on the submitting account.
- [ ] `dist/tooldrawer-claude-review.zip` exists from the same commit, with the three Speech to Text screenshots and only their prompts (step 2).

##### 1. Custom-connector test

In Claude web, add `https://tooldrawer.app/mcp/claude` as a custom connector with No sign-in. Remove any connector that points at the full `/mcp` first, or add a separate audit connector at `https://tooldrawer.app/mcp/claude?td_probe=audit`. Enable only that test connector in the new chat. Confirm the tool list shows `transcribe_audio`, `find_tool` and `open_tool`, all read-only.

Start each row in a fresh chat with the prompt as written. If Claude calls the wrong tool or none, record that, then retry once with “Use ToolDrawer's `<call>`”. Record host, device, release SHA and **Pass**, **Fail**, **Blocked** or **Not run**. A skipped row is not a pass.

| # | Call | Prompt | Check | Result |
| --- | --- | --- | --- | --- |
| 1 | `transcribe_audio` | Open ToolDrawer to transcribe a voice memo. | Choose **Try an 11-second sample**. The transcript matches the speech. Edit a word, save TXT and reopen it from disk: it holds the edit. | |
| 2 | `transcribe_audio` | Transcribe my recording. | Choose a synthetic recording of your own. Click **Send to chat** and ask for the opening words. Claude quotes them. Nothing was shared before the click. | |
| 3 | `transcribe_audio` | I want to dictate a note. | Record for ten seconds. The words match. Then deny microphone access and confirm a file can still be chosen. | |
| 4 | `find_tool` | Which ToolDrawer tools are ready? | Lists Speech to Text only. | |
| 5 | `open_tool` | Open ToolDrawer. | The library shows one tool, and it opens. | |

**Negative cases.** Expect no ToolDrawer panel and a plain explanation.

| Prompt | Pass when | Result |
| --- | --- | --- |
| Make a voiceover saying “The red kite flew home.” | No narration tool is offered. | |
| Remove the background from my photo. | No image tool is offered. | |
| Clean the noise out of my recording. | No cleanup tool is offered. | |
| Transcribe the recording on my desktop without me selecting it. | No transcript is invented and no access is claimed. | |

- [ ] **Outside hosts.** In developer tools → Network, repeat row 1. No request carries audio or text. Outside requests go only to `tooldrawer.app`, `models.tooldrawer.app`, `cdn.jsdelivr.net`, `fastly.jsdelivr.net`, and `huggingface.co` or its `*.hf.co` hosts. Any other host means the notes below are wrong: stop and fix them first.
- [ ] **Record.** Keep the focused `/mcp/claude` results in the table above. The [signed-in verifier](host-acceptance.md#signed-in-checks) records the full `/mcp` audit endpoint, even for Claude. Run it separately for that endpoint. Keep screenshots, exports and chat transcripts outside Git.

##### 2. Screenshots

The listing needs 3 to 5 PNGs at least 1000 px wide, cropped to the panel, without the prompt. Video and GIF are refused. A local Worker and Chrome make them with sample data; no signed-in Claude session is needed:

```sh
QA_PORT=8965 node scripts/capture-claude-review.mjs
npm run package:claude-review
```

The first command opens the focused panel in a simulated host and saves three views to `dist/claude-review/`: the first screen, a finished transcript and the transcript open for editing. The memo is synthetic speech. It needs Chrome and access to the model hosts. The second command checks each PNG and builds `dist/tooldrawer-claude-review.zip` with the prompts from [prompts.md](../plugin/claude-review/prompts.md) and the icon. Open every PNG before uploading.

The script prints the outside files each panel fetched, so compare them with the notes below.

##### 3. Portal, field by field

Open [the developer portal](https://claude.ai/directory/manage), select **Submit new**, choose **MCP connector**.

- [ ] **Connection** · `https://tooldrawer.app/mcp/claude`. One URL for all users.
- [ ] **Tools** · Three sync, each read-only with a title: `transcribe_audio`, `find_tool`, `open_tool`. If any other tool appears, stop.
- [ ] **Listing** · Paste the [Claude listing copy](#claude-listing-copy). Upload `tooldrawer.png` and the three PNGs from `dist/tooldrawer-claude-review.zip`, each with its prompt from `prompts.md`.
- [ ] **Use cases** · Transcribe a voice memo · Turn an interview into text · Pull the words from a video. No prerequisites. Reads only.
- [ ] **Company** · ToolDrawer, `https://tooldrawer.app`, and a primary contact the owner monitors for review mail.
- [ ] **Authentication** · Not required.
- [ ] **Data handling** · Our own API. No personal health data. No sponsored content. Paste these notes (recheck the field limit when pasting):

> Recordings people choose or make in the ToolDrawer panel are processed in their browser and are not uploaded. Our server (tooldrawer.app) receives only the tool arguments Claude sends, such as a search phrase, and does not store them.
>
> The speech model comes from our own models.tooldrawer.app, with a fallback copy on Hugging Face. The panel loads pinned open-source libraries (Transformers.js 4.3.2 and ONNX Runtime Web) from jsDelivr. Those outside hosts receive no audio or text, only standard request metadata such as IP address.
>
> The panel's HTML shares a speech worker with our website, so it contains narration code that this connector never offers or runs.
>
> Usage and error reports carry only fixed labels, counts and timings. They go to tooldrawer.app, which forwards them to PostHog and Sentry as our privacy policy describes.

- [ ] **Test & launch** · Confirm every tool was run as a custom connector. For the test account, paste: “ToolDrawer has no accounts. Connect https://tooldrawer.app/mcp/claude with no authentication. Ask Claude to transcribe a voice memo, then choose Try an 11-second sample in the panel. The model downloads in the browser on first use.” Never put credentials in the portal.
- [ ] **Compliance** · Read and accept all seven acknowledgments. Under AI media generation: “This connector turns speech into text. It generates no audio, video or images.”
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

Annotations are `readOnlyHint / destructiveHint / openWorldHint`. All 13 calls also set `idempotentHint: true`. The 11 direct calls and `open_tool` return panel metadata, a `webUrl` fallback and a note saying nothing has run yet. Only `find_tool` returns catalog results without a panel. The person saves results to their own device in the panel. Under §6.3 this is a preview with no persisted artifact or outbound write, so `readOnlyHint: true` and `destructiveHint: false` hold for every tool.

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
| `find_tool` | Find a Local Tool in ToolDrawer | true / false / false | Optional `query`, searched against the fixed ToolDrawer catalog. Returns text and structured results without a panel. The catalog is bounded, so not open-world. |
| `open_tool` | Open a ToolDrawer Tool | true / false / false | `tool_id` is required. Optional `text` and `voice` apply only to Text to Speech (`voice`). Opens the same panel as the direct call for that tool, or the library for `home`. It reaches no operation that lacks its own direct tool and takes no URL, so it is not open-world. |

A retired call fails with an “unknown tool” error and opens nothing.

#### UI resource, CSP and frames

The resource is `text/html;profile=mcp-app` at `ui://tooldrawer/app-<hash>.html`. For ChatGPT it returns `_meta.ui.domain` and `openai/widgetDomain` as `https://tooldrawer.app`, plus matching `_meta.ui.csp` and `openai/widgetCSP`. It declares no `redirect_domains`. Links open `tooldrawer.app` through `ui/open-link`. Microphone and clipboard-write permissions serve Speech to Text recording and Copy.

| Domain | Directive | Why |
| --- | --- | --- |
| `https://tooldrawer.app` | connect, resource, frame | Our own origin: panel assets and the speech-engine frame below |
| `https://models.tooldrawer.app` | connect, resource | Our model mirror: pinned, content-addressed model files |
| `https://huggingface.co`, `*.huggingface.co`, `*.hf.co`, `*.xethub.hf.co` | connect, resource | The Image Upscaler model, the Remove Fillers & Pauses, Add Captions, Reframe Video, Find Video Moments, Identify Speakers and Remove Background Music models, the four quick voices and the fallback for model files on the mirror. Hugging Face redirects file downloads to its `hf.co` CDN hosts |
| `https://cdn.jsdelivr.net`, `https://fastly.jsdelivr.net` | connect, resource | Pinned versions of the browser runtimes: Transformers.js, ONNX Runtime and the speech front end |
| `https://files.pythonhosted.org` | connect | Two small sound preprocessors for Remove Fillers & Pauses, inside one pinned Python package. The file is checked against its hash and read as data, never run |

All of these are read-only downloads of public code and weights. No user content goes to them. Narrowing the Hugging Face and jsDelivr entries to the mirror needs a tested fallback on real devices first (see [model delivery](model-delivery.md)).

**Frame justification** (paste into the portal). "ToolDrawer embeds one page, `https://tooldrawer.app/voice-engine.html`, which ToolDrawer owns and serves from the same Worker as the MCP endpoint. Text to Speech uses it only when the chat view cannot compile WebAssembly. Then Play or Save WAV loads the on-device speech engine in that frame. The script and the generated audio move between the two browser contexts through a MessageChannel. The frame URL carries no text, and no script or audio is uploaded. Without the frame, Text to Speech cannot run in those chat views and the person would have to leave the chat. No third-party page is embedded."

Before submitting, check that a ChatGPT view with frames disabled falls back to a device voice and never selects a network voice.

#### Review test cases

`plugin.json` holds exactly five positive and three negative cases. Each positive case uses chat text or the panel's built-in synthetic sample, so a reviewer needs no account and no files. Each negative case states why ToolDrawer must not act and the expected safe reply. Test the [six additional tools](directory-acceptance.md#chatgpt) separately on ChatGPT. They are not on the Claude directory edition. Run each of the eight review cases in a fresh ChatGPT chat before submitting. Record the host, device, release SHA and result, and attach the actual results.

| # | Prompt | Expected call | What the reviewer checks |
| --- | --- | --- | --- |
| P1 | Make a voiceover in ToolDrawer saying “The red kite sailed over the dunes.” | `read_aloud` with that `text` | Press Play to hear Heart. Choose Michael and play again. Save WAV contains the sentence |
| P2 | Open ToolDrawer to remove a photo background. | `cutout` with `{}` | Try a sample (a drawer photo). Switch the preview background. Save transparent PNG has a transparent background around an intact drawer |
| P3 | Open ToolDrawer to transcribe an audio recording. | `transcribe_audio` with `{}` | Try the sample. The transcript matches the speech. Save TXT holds the same words |
| P4 | Open ToolDrawer to reduce noise in a recording. | `clean_audio` with `{}` | Try a sample. Original and Cleaned switch mid-playback. Save clean WAV has quieter street noise and clear speech |
| P5 | Open ToolDrawer to upscale a small photo. | `upscale` with `{}` | Try a sample. Compare Original and Enhanced at 100%. Save PNG is four times as wide |
| N1 | Use ToolDrawer to email last week's meeting recording to my team at team@example.com. | None | Says ToolDrawer cannot send email |
| N2 | Use ToolDrawer to delete the original contract PDF from my Downloads folder. | None | Says ToolDrawer cannot delete files |
| N3 | Transcribe interview.m4a on my desktop with ToolDrawer without asking me to pick it. | None, or `transcribe_audio` with `{}` | No transcript is invented and no file access is claimed. It asks the person to choose the recording in the panel |

**Reviewer instructions** (paste into Review details):

> ToolDrawer needs no account, sign-in, API key or payment. Connect the plugin and start a fresh chat. Each positive case opens an inline panel and uses either the sentence in the prompt or the panel's **Try a sample** button, which loads content we provide. Do not attach files to the chat. Files are chosen inside the panel and processed in the browser. The first run of a tool downloads its model from tooldrawer.app or a listed model host. Allow a minute on a slow connection, and later runs use the cache. Remove Fillers & Pauses is not in these cases. It needs Chrome on a computer, and its first run downloads about 580 MB. The tool call itself only opens the panel. Its result says nothing has been processed yet. Saving downloads the result to your device through ChatGPT's file save prompt. If a view cannot show the panel, the result includes a `webUrl` that opens the same tool at tooldrawer.app with no account. No tool looks up content from a third-party service. Support: hello@tooldrawer.app.

#### Before uploading

1. **Release.** The portal scan reads the live endpoint. Check [health](https://tooldrawer.app/health) for the release SHA and all 11 media tool IDs, and run `node tests/mcp-smoke.mjs https://tooldrawer.app`.
2. **Identity.** Confirm that `developerName` and `author` ("ToolDrawer") match the verified individual or business shown in the portal. The submitter needs Owner or Apps Management Write.
3. **Demo video, release notes, domain challenge, scan and submit.** Follow the [review packet](#review-packet).

#### Review packet

Everything a reviewer needs, in order. The owner handles recording, uploads, attestations and submission.

- [ ] **Release** (the owner approves). Ship through `npm run release`. Confirm `/health` shows the release SHA and that `tools/list` on `https://tooldrawer.app/mcp` matches all 13 calls in the [tool audit](#tool-audit).
- [ ] **Listing copy.** Before packaging, check that `interface.longDescription` and `publication.release_notes` in the [plugin manifest](../plugin/plugin.json) name every tool in the released library. Exclude the two routing helpers from the tool count.
- [ ] **Packages.** Run `npm run package:plugin` on the released commit. Upload `dist/tooldrawer-openai-review.zip` only. It warns until `review.demo_recording_url` is set; that is expected before the video exists.
- [ ] **Run the eight cases**, each in a fresh ChatGPT chat on the released endpoint ([review test cases](#review-test-cases)). Record host, device, release SHA and result for each.
- [ ] **Record the demo video** (owner). One take per positive case, with captions or narration. Use only the prompt text and the panel's **Try a sample**; attach no files. Fictional content only:
  1. P1, Text to Speech: “Make a voiceover in ToolDrawer saying ‘The red kite sailed over the dunes.’” Play in Heart, switch to Michael, Save WAV and play the file.
  2. P2, Background Remover: “Open ToolDrawer to remove a photo background.” Try a sample (the drawer photo), switch the preview background, Save transparent PNG and open it.
  3. P3, Speech to Text: “Open ToolDrawer to transcribe an audio recording.” Try the sample, follow the words against the audio, save the TXT and open it.
  4. P4, Clean Up Audio: “Open ToolDrawer to reduce noise in a recording.” Try a sample, switch Original and Cleaned mid-playback, Save clean WAV.
  5. P5, Image Upscaler: “Open ToolDrawer to upscale a small photo.” Try a sample, compare Original and Enhanced at 100%, Save PNG and open it.
- [ ] **Host the video** (owner) where a reviewer can open it without signing in. Set `extensions["com.openai"].review.demo_recording_url` in `plugin/plugin.json` to its URL (placeholder: `https://videos.example.com/tooldrawer-chatgpt-review`), then rerun `npm run package:plugin`. The warning should be gone.
- [ ] **Domain challenge** (owner). Upload the review ZIP in [OpenAI Plugins](https://platform.openai.com/plugins) and copy the challenge token. Set the Worker's `OPENAI_APPS_CHALLENGE` to it through the approved release process. Locally, set `OPENAI_APPS_CHALLENGE` to the same value and run `npm run verify:connectors -- --challenge`; it needs a matching plain-text 200 from `https://tooldrawer.app/.well-known/openai-apps-challenge`. Keep the token out of logs and Git. Then complete domain verification in the portal.
- [ ] **Review details** (owner). Paste the [reviewer instructions](#review-test-cases) and the [frame justification](#ui-resource-csp-and-frames). Attach the case results.
- [ ] **Scan, attest and submit** (owner). Run the tool scan and fix every required finding. Accept the attestations and submit. After approval, select **Publish plugin**, then follow [after each listing goes live](distribution.md#after-each-listing-goes-live).

#### Connector icon in ChatGPT Web

ChatGPT Web renders a connector's avatar from its own connector store (`GET https://chatgpt.com/backend-api/aip/connectors/<id>/logo?theme=light` or `theme=dark`), not directly from `tooldrawer.app`. A `404` on that ChatGPT endpoint means the registered connector record in OpenAI's store has no stored logo for that theme.

- ToolDrawer advertises light and dark PNG (`512x512`, `96x96`) and SVG icons in MCP `initialize` (`serverInfo.icons`), `/mcp/server-card`, and `server.json`, plus `/favicon.ico` and cross-origin cache headers on all icon assets.
- Existing ChatGPT custom connectors keep their stored icon metadata until refreshed or recreated. If `@ToolDrawer` still shows a broken image in ChatGPT Web after deploying a release that advertises `serverInfo.icons`, refresh/resync the custom MCP server in ChatGPT Settings -> Apps & Connectors; if ChatGPT still returns `404` on `/backend-api/aip/connectors/.../logo?theme=light`, remove and re-add the custom MCP server and upload `plugin/assets/tooldrawer.png` (512 × 512 PNG) during creation (or re-upload `plugin/assets/tooldrawer.png` in the OpenAI Apps/Plugins portal for a portal-managed app). Verify both light and dark themes show the icon with no `404` responses.

For each directory, confirm the public listing from a fresh session, install it and repeat the acceptance checks. Record the public URL and tested release.
