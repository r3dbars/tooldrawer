# Demo storyboards

Five demos, each under 45 seconds. Each one shows a person's input, the panel opening in chat, the check and the file they keep. Use the synthetic files in [files/](files/). Record in a fresh chat with ToolDrawer connected. Crop the browser to the chat. Turn off notifications and hide the account name and chat history.

The expected results below come from local runs on December 18, 2026: a local Worker on port 4715, standalone tool pages in headless Chromium at 1100 px, and the saved files reopened. They were not recorded inside Claude or ChatGPT. Do a full take in each host before publishing a video, and re-record if the result differs.

**Rules for every demo**

- Say only what the take shows. "Stays on your device" refers to files chosen inside the panel. Text typed in chat goes to the chat provider, and tool arguments reach ToolDrawer's server.
- Show the check, not just the result: the original audio, both drafts, the receipt beside the row.
- Show the first-run model download once, or cut it with a visible "model downloads once" caption. Never hide a wait by implying it is instant.
- Claude's directory build has no audio or image generation. Record demo 4 in ChatGPT only, or in Claude with the full `/mcp` custom connector, and never with the Claude listing.

| # | Outcome | Tool call | Hosts | Length |
| --- | --- | --- | --- | --- |
| 1 | Share a letter without the private details | `redact` | Claude, ChatGPT | 40 s |
| 2 | Turn a voice memo into notes | `transcribe_audio` | Claude, ChatGPT | 40 s |
| 3 | See what changed in a revised estimate | `compare` | Claude, ChatGPT | 35 s |
| 4 | Hear a script in a natural voice and keep the WAV | `read_aloud` | ChatGPT, Claude custom `/mcp` | 30 s |
| 5 | Turn receipts into a spreadsheet | `spreadsheet` | Claude, ChatGPT | 35 s |

## 1. Redact a PDF before sharing

**I have** a repair notice with my name, address, phone and account number. **I want** a copy I can send to a contractor. **I check it by** looking at every mask on the page. **I leave with** a flattened PNG with no hidden text layer.

**Input** `files/tenant-letter.pdf` (fictional tenant Riley Brooks, example.com addresses, 555 numbers)

**Prompt** `Open ToolDrawer to hide contact details in a PDF before I share it.`

| Time | Screen | Caption or voice |
| --- | --- | --- |
| 0–4 s | Type the prompt and send it | "A notice with my contact details." |
| 4–8 s | Redact opens inline. Choose `tenant-letter.pdf` | "I choose the file in the panel. It isn't uploaded to the chat." |
| 8–16 s | Four masks appear over both email lines and both phone lines | "It finds email addresses and phone numbers." |
| 16–30 s | Tap Riley, Brooks, the street address and the account number. The count rises to 13 | "The name and account number need a tap. Check every line." |
| 30–37 s | Choose **Save flattened PNG**. Open the PNG | "The saved copy is a flat image." |
| 37–40 s | Hold on the opened PNG | "No ToolDrawer account needed." |

**Expected result** Four suggested masks cover the full lines that contain `riley.brooks@example.com`, `312-555-0144`, `frontdesk@example.org` and `312-555-0199`. The name, address and account number `4471-2290-18` are not suggested. After you mask them, the panel shows 13 masks. The saved PNG is 1224 × 1584 with every seeded detail covered. Suggestions cover whole lines, so the words before an email address are hidden too.

**Do not claim** that it finds every personal detail. Say "check every line" on screen.

## 2. Transcribe a voice memo

**I have** a 34-second memo from a site visit. **I want** text I can paste into an email. **I check it by** replaying the memo beside the words. **I leave with** a TXT file.

**Input** A voice memo of `files/voice-memo-script.txt`. Record it yourself on a phone, or save it from ToolDrawer Text to Speech with the Michael voice. `scripts/listing-screenshots.mjs` saves the same file to `dist/listing/harbor-street-memo.wav`. Keep audio out of Git.

**Prompt** `Open ToolDrawer to transcribe a voice memo.`

| Time | Screen | Caption or voice |
| --- | --- | --- |
| 0–4 s | Send the prompt | "A voice memo from a site visit." |
| 4–9 s | Transcribe opens. Choose the memo | "It transcribes in the panel, on this device." |
| 9–20 s | Progress, then the transcript with `[00:00]` and `[00:21]` | "First use downloads a small model once." |
| 20–32 s | Press play on the original. Follow "February 2, instead of January 12" | "Play the original to check names and numbers." |
| 32–40 s | Choose **Send to chat** where shown, or **Copy**. Ask for a two-line follow-up email | "I choose what goes back to the chat." |

**Expected result** 82 words in two timestamped paragraphs, starting "Quick note after the site visit at Harbor Street." Numbers come out as 14, February 2 and January 12. The price is spelled out: "two thousand, one hundred and fifty dollars". Expect small differences between runs. One earlier run heard "sight visit" and "They ask". That is why the demo shows the replay. **Download TXT** saves the same text.

**Do not claim** support for other languages. The panel says English.

## 3. What changed between two estimates

**I have** an original and a revised estimate from a builder. **I want** every change listed before I sign. **I check it by** reading each pair against the line numbers. **I leave with** a TXT list of changes.

**Input** `files/estimate-v1.txt` and `files/estimate-v2.txt`

**Prompt** `Compare two versions of an estimate in ToolDrawer.`

| Time | Screen | Caption or voice |
| --- | --- | --- |
| 0–4 s | Send the prompt | "The builder sent a revised estimate." |
| 4–12 s | Choose the original, then **Choose a revision**, then **Compare versions** | "Both drafts stay on this device." |
| 12–26 s | Scroll the six results. Pause on Installation, Deposit and the removed guarantee | "Installation is now extra. The deposit went up. The guarantee is gone." |
| 26–35 s | Choose **Save TXT** and open it | "A list I can send back with questions." |

**Expected result** "6 changes to review". Five review pairs: L2 title "(revised)", L5 date December 1 → 9, L14 installation included → "excluded, quoted separately at $2,150", L19 deposit 30% → 50%, L20 start January 12 → February 2, 2027. One removal: L21 "All work is guaranteed for two years." The TXT lists the same six items with line numbers.

**Do not claim** legal review. The tool lists text changes.

## 4. Read a script aloud and keep the WAV

**I have** a short script for a shop announcement. **I want** to hear it in a natural voice. **I check it by** following the highlighted words while it plays. **I leave with** a WAV file.

**Input** The text of `files/read-aloud-script.txt`, pasted into the prompt

**Prompt** `Make a voiceover in ToolDrawer saying "Welcome to Harbor Street Kitchens. Our showroom is open Tuesday to Saturday, from ten until six. Bring a photo of your kitchen and we will sketch two layouts while you wait. Ask for Morgan."`

| Time | Screen | Caption or voice |
| --- | --- | --- |
| 0–5 s | Send the prompt | "A script for the shop." |
| 5–10 s | Text to Speech opens with the script ready. Press **Play** | "It opens ready to play." |
| 10–22 s | Words highlight as it reads. Open voices and try one other voice | "Pick a voice and listen first." |
| 22–30 s | **Save** the WAV and play it from the file | "The voice runs on this device." |

**Expected result** About 13 seconds of speech in the Heart voice, saved as a 24 kHz mono WAV. Transcribing that WAV with ToolDrawer gives the script back word for word, with "ten until six" spelled out.

**Do not claim** that the script stays private. It travels in the chat prompt and in the tool arguments. Say "the voice runs on this device".

## 5. Receipts to a spreadsheet

**I have** two receipt photos. **I want** a CSV for my expenses. **I check it by** comparing each total with the receipt. **I leave with** a CSV file.

**Input** The built-in sample, River Market and Lake Books. For your own take, use two receipt photos with fictional merchants.

**Prompt** `Open ToolDrawer to turn receipts into a CSV.`

| Time | Screen | Caption or voice |
| --- | --- | --- |
| 0–4 s | Send the prompt | "Two receipts for my expenses." |
| 4–10 s | Spreadsheet opens. Choose **Try a sample** | "Pick photos or a PDF in the panel." |
| 10–22 s | A table with Source, Merchant, Date and Total appears. Open **Check scanned text** | "Check each total against the scan." |
| 22–35 s | Edit a cell, choose **Save CSV** and open it | "The CSV keeps my edit." |

**Expected result** Two rows under Source, Merchant, Date and Total: River Market, 12/11/2026, 32.95, and Lake Books, 12/11/2026, 18.50. The CSV starts with a byte-order mark and quotes every field. The panel warns that the Source column contains filenames.

**Do not claim** that it reads every receipt layout. Show the check.
