# Listing copy

Proposed copy for both directories, written against the behavior checked on December 18, 2026. It replaces the drafts in [directory submission](../connector-submission.md#listing-copy) only after the owner approves it. Lengths were measured with `node -e 'console.log(process.argv[1].length)' "<text>"`.

## Rules this copy follows

- **Files, not everything, stay on the device.** Files chosen inside a panel are processed in the browser. The chat provider gets what is typed in chat and anything sent back with **Send to chat**. ToolDrawer's server gets tool arguments, such as text to read aloud. Every privacy line says this.
- **No pricing in the ChatGPT listing.** OpenAI's [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) forbid advertising pricing, subscriptions or trials, comparisons with other products and unverifiable claims. The ChatGPT copy says "no ToolDrawer account or sign-in" and never says free, subscription, best, fastest or private by default.
- **The Claude listing stays within the focused build.** The Claude endpoint `https://tooldrawer.app/mcp/claude` serves only the tools in `directoryIds` in [src/edition.js](../../src/edition.js). Its copy names no narration, audio cleanup or image editing.
- **Show the check.** Suggestions and transcripts can be wrong. The copy says the person reviews the result before saving.

## The pitch (website, social posts, README)

> Free AI tools, right in your chat. No accounts. No subscriptions. Your files stay on your device.

Use it on our own pages only, not in either directory. Two qualifiers keep it true:

- "Your files stay on your device" means files chosen inside a tool. Where space allows, add "Pick a file in the tool and it's processed on your device."
- "No subscriptions" is true of the free tools. If ToolDrawer Pro launches with paid hosted models, change this to "The free tools need no account or subscription." Pro is "coming soon" on `/pro` today.

## ChatGPT (full package, `https://tooldrawer.app/mcp`)

Field limits from [OpenAI submission](https://developers.openai.com/plugins/deploy/submission): display name 30, short description 30, long description 4000, up to three starter prompts of 128 each. Screenshots are no longer shown in the directory.

**Display name** (10) · ToolDrawer

**Short description** (30) · Transcribe, redact and narrate

The current `shortDescription`, "Voiceovers and photo edits" (26), is also accepted. The new one names the three most used jobs. Changing it also means updating `tests/plugin.test.mjs` and [directory submission](../connector-submission.md), which must contain the short description.

**Long description** (1,015)

> ToolDrawer opens a focused tool inside the conversation for jobs that need a file and a careful check. Turn a script into a voiceover and save the WAV. Transcribe a voice memo and replay the original beside the text. Cover names, email addresses and phone numbers on a screenshot or PDF, then save a flattened copy. Reduce background noise in a recording, cut a product out of a photo, turn receipts into an editable CSV, or list what changed between two drafts.
>
> Files you choose inside a ToolDrawer tool are processed in your browser on your device. They are not uploaded to ToolDrawer. Models download once on first use. ChatGPT receives what you type in the conversation and anything you send back with Send to chat. ToolDrawer's server receives the tool arguments ChatGPT passes, such as text to read aloud.
>
> No ToolDrawer account or sign-in. Every tool has a sample to try before you choose a file. Suggestions can miss details, so each tool lets you check the result before you save it.

**Category** · Productivity

**Starter prompts** (unchanged from `plugin/plugin.json`)

1. `Make a voiceover in ToolDrawer saying "The red kite sailed over the dunes."`
2. `Open ToolDrawer to remove a photo background.`
3. `Open ToolDrawer to reduce noise in a recording.`

**Release notes** · Keep the current text in `plugin/plugin.json` for the first submission.

## Claude (focused build, `https://tooldrawer.app/mcp/claude`)

Field limits from [Claude submission](https://claude.com/docs/connectors/building/submission): server name 100, one-liner 200, description 2,000, one to five categories. The slug is permanent.

**Server name** · ToolDrawer

**One-liner** (172) · Transcribe recordings and pull text, tables and receipts from scans. Redact screenshots and PDFs, compare documents and sort feedback. Files you choose stay on your device.

**Description** (1,071)

> ToolDrawer opens a focused tool in the conversation for document and recording chores. Transcribe a voice memo and replay the original beside the text. Pull text from a scan, or turn receipts into an editable CSV. Cover names and contact details on a screenshot or PDF and save a flattened copy. List what changed between two versions of a document, check a proposal for the wrong client name, fill the same details into several PDF forms, or group survey replies by theme with the quotes behind each one.
>
> Files you choose inside a ToolDrawer tool are processed in your browser on your device. They are not uploaded to ToolDrawer. Models download once on first use. Claude receives what you type in chat and anything you send back with Send to chat. ToolDrawer's server receives the tool arguments Claude passes, such as a search phrase.
>
> No ToolDrawer account, API key or sign-in. Every tool has a sample, so you can try it before choosing a file. Automatic suggestions can miss details. Check the result before you save or share it.

**Categories** · Productivity first, then the closest document or writing category the portal lists. The portal's list was not visible from here.

**Use cases** · Transcribe a voice memo · Extract text from a scan · Redact contact details before sharing. Nothing is needed before connecting. Reads only: every tool opens a panel, and the person saves results.

**Slug** · `tooldrawer`. Its listing URL becomes `https://claude.ai/directory/connectors/tooldrawer`. Put that URL in `DIRECTORY_LISTINGS.claude` only after the listing is public ([README](README.md#switching-to-directory-links)).

**Screenshots** · Five PNGs from `scripts/listing-screenshots.mjs`, each with its prompt. All inputs are synthetic.

| # | File | Prompt | What it shows |
| --- | --- | --- | --- |
| 1 | `1-transcribe.png` | Open ToolDrawer to transcribe a voice memo. | 34-second synthetic memo, timestamped transcript, play button, Copy and Download TXT |
| 2 | `2-redact.png` | Open ToolDrawer to hide contact details in a PDF before I share it. | `tenant-letter.pdf` with suggested and hand-added masks, 13 masks, Save flattened PNG |
| 3 | `3-compare.png` | Compare two versions of an estimate in ToolDrawer. | Six changes between the two estimates, including installation and deposit |
| 4 | `4-spreadsheet.png` | Open ToolDrawer to turn receipts into a CSV. | Two receipt rows with totals 32.95 and 18.50 |
| 5 | `5-extract.png` | Open ToolDrawer to extract text from a scan. | Recipe text in an editable box. OCR reads "3 thsp" for "3 tbsp", which shows why review matters. Retake if a cleaner run is preferred |

## Privacy summary (both directories)

> ToolDrawer has no accounts. Files you choose inside a ToolDrawer tool are processed in your browser and are not uploaded to ToolDrawer. Your AI app receives what you type in chat and anything you choose to send back. ToolDrawer's server receives the tool arguments your AI app passes, such as text to read aloud or a search phrase, to open the right tool. Basic diagnostics are on by default and can be turned off on the privacy page, or under Card diagnostics in a chat. They contain fixed labels, counts and timings, never your text, audio, file contents, filenames or links, and are processed by Cloudflare, PostHog and Sentry. Detailed usage reports are opt-in. Models are cached in your browser after the first download. Full policy: https://tooldrawer.app/privacy

Checked against the privacy page in `src/worker/pages.js` (effective December 17, 2026). Recheck the live `/privacy` page and [telemetry](../telemetry.md) before pasting. The OpenAI guidelines require the policy to cover data categories, purposes, recipients, retention and user controls. The [Claude submission notes](../connector-submission.md#claude-edition-compliance) list third-party model and runtime sources that the panel CSP still allows. If they remain, name each model source in the policy.
