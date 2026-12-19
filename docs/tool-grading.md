# Grading MCP tool descriptions

An agent picks a ToolDrawer call from `tools/list` alone. MCP directories grade those definitions, and the grade decides where a server ranks. `npm run tools:grade` grades ours the same way, on all three servers, and flags tools an agent could confuse.

```sh
npm run tools:grade                          # /mcp, /mcp/claude and the local stdio server
npm run tools:grade -- --server local -v     # one server, with the reason for every lost point
npm run tools:grade -- --url https://tooldrawer.app/mcp   # a live endpoint
npm run tools:grade -- --check               # exit 1 below 4.5 or on any overlap
npm run tools:grade -- --judge               # also ask claude -p, median of 3 runs, or 5 when they straddle 4.5 (heavy job: take a slot first)
npm run tools:grade -- --judge --offline     # report the cached judge runs only, with no new calls
```

The bar: **every tool scores at least 4.5 of 5, and every near-sibling pair is told apart on both sides.** [tests/tool-grade.test.mjs](../tests/tool-grade.test.mjs) holds both hosted endpoints to it in `npm run check`. `packages/tooldrawer/test/mcp-quality.test.mjs` holds the local server to it.

## Where the rubric comes from

The directories use the Tool Definition Quality Score (TDQS). Its spec is public, including the exact prompts:

- Spec: [glama-ai/tool-definition-quality-score](https://github.com/glama-ai/tool-definition-quality-score), read at commit `b9881b0c` (v1.3, 2026-09-03).
- Rationale: [Introducing the Tool Definition Quality Score](https://glama.ai/blog/2026-04-03-tool-definition-quality-score-tdqs).
- Our listing and its per-tool scores: [glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer). Each tool has a page at `.../tools/<name>` with a score and a reason for each dimension.

Each tool gets 1 to 5 on six dimensions:

| Dimension | Weight | 5 means |
| --- | --- | --- |
| Purpose clarity | 25% | A specific verb and resource that tells the tool apart from its siblings |
| Usage guidelines | 20% | When to use it, when not to, and which sibling to use instead |
| Behavioral transparency | 20% | What the call does beyond its annotations. Contradicting an annotation scores 1 |
| Parameter semantics | 15% | Meaning beyond the schema. No arguments starts at 4; a fully described schema starts at 3 |
| Conciseness and structure | 10% | Purpose first, every sentence earns its place |
| Contextual completeness | 10% | Enough to call it right the first time, including what comes back |

The tool score is the weighted sum, rounded half-up to one decimal. A is 3.5 and up, B 3.0, C 2.0. The server's tool quality is `0.6 × mean + 0.4 × min`, so one weak tool drags the whole server. Coherence scores the set on disambiguation, naming consistency, tool count and completeness. The overall grade is `0.7 × tool quality + 0.3 × coherence`.

## How the rules grade each dimension

The directory asks an LLM. `scripts/tool-grade/rubric.mjs` applies text rules built on the same anchors, so it is fast, free and repeatable. Every lost point comes with a reason (`-v`).

| Dimension | Rules |
| --- | --- |
| Purpose | 2 if the text is the name. 3 if the first sentence is under six words. 5 needs a first sentence that starts with a task verb and a "For <case> use <call>." sentence for every near sibling. A tool with no near sibling can earn 5 with an explicit when-to-use sentence instead. |
| Usage | 5 is the spec's "explicit when, when-not and alternatives": every near sibling pointed to, plus either two named alternatives or one alternative with "Use it for ..., not for ...". 4 for one pointer, or when and when-not sentences. 2 when most sentences are UI steps. |
| Behavior | 1 when a description says the tool mutes, erases, removes, masks or cuts while `readOnlyHint` is true and never says the original stays unchanged. Otherwise one point each for annotations, saying where the work runs, saying what the call does or returns, and naming a limit. 5 also needs what reaches the chat, a server or the disk. |
| Parameters | No arguments: 4, or 5 with "call with {}", the inputs the user picks in the panel and a format or limit. With arguments: 3 for a described schema, +1 when the description says when to pass or omit an argument, +1 when each argument's own description carries a rule, unit, default or example. Steps such as "Enter a question" that read like missing arguments cost a point. |
| Conciseness | Starts at 5. Loses a point for going over 500 characters plus 40 for each argument after the first, for opening with an instruction instead of the task, for walking through button labels, for a fragment under four words, or for repeating itself. |
| Completeness | 1, plus one each for naming the result, the input, what the call returns or opens, and where the result ends up. Without what the call returns it stays at 3. |

Coherence: disambiguation comes from the overlap check below. Naming is the share of names that start with a verb. Tool count follows the spec's anchors (3 to 15 is 5, 16 to 25 is 3, 26 to 49 is 2). Completeness cannot be judged from rules, so it stays at 3 unless the judge runs.

### Overlap

A pair is a **near sibling** when an agent could pick either tool for the same request: the same kind of input and a similar kind of result. `NEAR_SIBLINGS` in the rubric lists them, such as `redact` and `private_copy`, `clip` and `clip_proof`, `extract` and `searchable_pdf`. Pairs whose own text reads alike are added automatically: TF-IDF cosine similarity of at least 0.22 between descriptions, leaving out sentences that point to a sibling, or purpose sentences sharing 40% of their words.

A near pair is **told apart** only when each side has a sentence such as "For a quote with context use clip_proof." that names the other. A pair whose descriptions are 0.5 alike overlaps whatever the pointers say.

## Calibration

The rules were tuned on the text the directory actually graded: `tools/list` from `https://tooldrawer.app/mcp` on 2026-12-18, scored at 16:55 UTC that day. That text and the directory's per-tool numbers are frozen in [tests/fixtures/tool-grade-calibration.json](../tests/fixtures/tool-grade-calibration.json). A test fails if the rules stop grading it B, drift more than 0.3 from its overall or minimum, average more than 0.35 off per tool, or stop finding `erase` the weakest tool. That keeps the grader from going soft.

All numbers are out of 5. "Rules" is `npm run tools:grade`; "judge" is `--judge` with `sonnet`.

| Grader | Text graded | Mean | Min | Tool quality | Coherence | Overall |
| --- | --- | --- | --- | --- | --- | --- |
| Directory (published) | production, 2026-12-18 | 3.8 | 2.8 | 3.4 B | 2.8 | **3.2 B** |
| Rules | production | 3.7 | 2.7 | 3.3 B | 2.5 | **3.1 B** |
| Judge | production | 3.4 | 2.7 | 3.1 B | 2.5 | **2.9 C** |

Per tool, against the directory: the rules are off by 0.26 on average and the judge by 0.45. Both correlate with it about equally (0.49 and 0.48): single LLM grades are noisy. Re-judging 15 unchanged tools moved them by 0.12 on average and up to 0.3. All three put `erase` at or near the bottom. The judge is the strictest of the three, so a pass on the judge is the harder bar.

Remaining disagreements: the directory flagged `erase`, `bleep` and `clip_proof` for describing a change while `readOnlyHint` is true. The rules flag `erase` and `bleep` and also `private_copy`, `redact`, `edit_audio` and `clip`, but not `clip_proof` ("Save"), since saving makes a new file. The judge flagged none. The rules are also stricter on disambiguation, because they require a pointer on both sides of every near pair, and more lenient on new text that satisfies their patterns: after rewording they score 5.0 where the judge scores 4.5. That is why the judge run is part of the evidence for any large rewording.

## Before and after

Three rounds. The first ([#26](https://github.com/r3dbars/tooldrawer-dev/pull/26)) reworded every description against the rules; its judge numbers are single runs. The second ([#36](https://github.com/r3dbars/tooldrawer-dev/pull/36)) made the judge measurement robust and worked through what the judge still marked down. The third ([#71](https://github.com/r3dbars/tooldrawer-dev/pull/71), this page's current numbers) rewrote the shared call sentence after an experiment, fixed the judge cache, settles close calls on five runs, and was judged again after the seven call merges ([#70](https://github.com/r3dbars/tooldrawer-dev/pull/70)) cut `/mcp` from 46 calls to 39 and `/mcp/claude` from 18 to 16. "≥ 4.5" counts tools at or above the bar.

| Server | Before #26: rules mean / min, ≥ 4.5 | Before #26: judge mean / min, ≥ 4.5 | After #26: judge (1 run) | After #36: judge median of 3 | Now: rules mean / min, ≥ 4.5 | Now: judge median, mean / min, ≥ 4.5 | Overlapping pairs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/mcp` (46, now 39) | 4.3 / 3.4, 17 of 46 | 4.1 / 3.5, 3 of 46 | 4.5 / 3.9, 39 of 46 | 4.6 / 4.0, 39 of 46 | 5.0 / 4.8, 39 of 39 | 4.7 / 4.5, 39 of 39 | 17 → 0 → 0 → 0 |
| `/mcp/claude` (18, now 16) | 4.3 / 3.4, 8 of 18 | 4.0 / 3.5, 0 of 18 | 4.3 / 3.9, 11 of 18 | 4.5 / 4.2, 11 of 18 | 5.0 / 4.8, 16 of 16 | 4.7 / 4.5, 16 of 16 | 2 → 0 → 0 → 0 |
| local stdio (10) | 4.7 / 4.2, 8 | 4.8 / 4.5, 10 | 4.7 / 4.5, 10 | 4.7 / 4.5, 10 | 4.9 / 4.5, 10 | 4.7 / 4.6, 10 | 4 → 0 → 0 → 0 |

After the seven merges ([calls with a mode](mcp-tools.md#calls-with-a-mode)), `/mcp` has 29 near pairs to tell apart instead of 40, and `/mcp/claude` 9 instead of 10. Every description stays within the length allowance.

The #26 judge numbers came from a prompt that never showed the judge a tool's input schema (see [The judge](#the-judge)), so they are not directly comparable. The #36 numbers on `/mcp/claude` were partly answers the judge gave with the `/mcp` sibling list (see [The judge](#the-judge)). The current numbers use the fixed prompt and cache.

### What moved the judge, pass by pass

Each pass judged every changed tool three times. Calls are fresh `claude -p` calls with `sonnet`.

| Pass | Change | `/mcp` ≥ 4.5 | `/mcp/claude` ≥ 4.5 | Calls |
| --- | --- | --- | --- | --- |
| 1 | `outputSchema` with bare fields (no descriptions), stopped early | most tools 4.45: completeness 4 for "undescribed fields" | | 94 |
| 2 | Short descriptions on the output fields; reworded the shared call sentence | 41 / 46 | 10 / 18 | 178 |
| 3 | The shared sentence says the call processes nothing | 40 / 46 | 11 / 18 | 149 |
| 4 | Fixed the judge prompt so it shows the input schema; call sentence moved right after the purpose | 38 / 46 | 10 / 18 | 188 |
| 5 | Purpose sentences say the job happens in an interactive panel (an experiment on 5 tools first, 15 calls) | 39 / 46 | 11 / 18 | 161 |
| 6 | Six call-sentence patterns tried on the six failing tools (below), then the winner on every tool; cache keyed by sibling list | 45 / 46 | 15 / 18 | 108 + 197 |
| 7 | `open_tool` rewritten; on `/mcp/claude` only, a fallback sentence for `spreadsheet` and `transcribe_audio` (an experiment on 9 variants first, 27 calls) | 46 / 46 | 17 / 18 | 27 + 40 |
| 8 | Judged again after the seven call merges, then the fixes below (an experiment on 3 `compare` variants first, 20 calls) | 35 → 39 / 39 | 12 → 16 / 16 | 249 |

What worked: described output fields lifted completeness from 4 to 5 on most tools (most now score 5, 5, 4, 4, 4, 5, which is 4.55). Fixing the prompt lifted the tools with arguments: `fit_thread` and `audiobook` stopped getting parameters 3. Saying "in an interactive panel" in the purpose sentence moved `private_copy` from 4.0 to 4.6 and `speaker_turns` from 4.2 to 4.6.

After pass 5, every tool under 4.5 scored 4 on purpose, with one reason in different words: the tool's job is to transcribe or compare, but the call only opens a panel. Pass 6 tested whether that was the judge's floor or the wording. Each pattern was judged three times on the same six tools: `takes`, `spreadsheet`, `compare`, `cluster` and `find_source` on `/mcp`, and `transcribe_audio` on `/mcp/claude`.

| Pattern | Call sentence, after the purpose sentence | Tools ≥ 4.5 (of 6) | Runs under 4.5 (of 18) |
| --- | --- | --- | --- |
| A (pass 5) | "…, in an interactive panel. Call with {}: it returns the panel's webUrl and processes nothing itself. The user picks … there; it is processed and kept on the device until saved or sent." | 4 | 7 |
| B | "…: this call opens the panel that does it on the user's device and returns its webUrl." | 4 | 6 |
| F | "…, in a panel on the user's device. This call opens that panel and returns its webUrl; it processes nothing itself." | 3 | 8 |
| V4 | "… This call opens the panel where the user does this, and processes nothing itself." | 4 | 9 |
| C | "… This call opens the panel where the user does this on their own device … The user picks … there; nothing is processed before that, and the result stays on the device until saved or sent." | 6 | 2 |
| **C6 (shipped)** | "… This call opens the panel where the user does this on their own device: call with {}. The user picks … there; nothing runs before that, and the result stays on the device until saved or sent." | **6** | **0** |

The words that cost the point were "processes nothing itself" right after a purpose sentence that does process something: the judge read the pair as a purpose the call does not carry out. Saying where the user does the job, and that nothing runs until they pick input, is the same truth without the contradiction. Across all of `/mcp`, C6 raised purpose 5 from 118 of 135 runs to 132 of 138, and behavior 5 from 11 of 135 to 42 of 138.

`open_tool` was a separate case: the judge found "open a panel" abstract and the voice clause hard to read. Its `/mcp` text now names what it opens (one tool panel or the library), says nothing runs until the user acts, and says what reaches the server (4.8 on every run). On `/mcp/claude`, `spreadsheet` and `transcribe_audio` lose sibling sentences, and the judge read the shorter text as only opening a panel. A focused-only sentence, "If no panel shows, give the user the webUrl.", answers the gap the judge named most often (what happens when the host cannot show the panel) and moved both to 4.6 and 4.8.

Pass 8 judged the merged text. Eight tool-and-endpoint pairs fell under 4.5, most on purpose: `compare`, `cluster` and `find_source` on both endpoints, `attention` on `/mcp` and `extract` on `/mcp/claude`. A merged call's first sentence named both jobs ("Show what changed between two versions of a document, or what two to four bids leave out"), and the judge read that, beside a call that only opens a panel, as a muddled purpose. It also called the mode sentence ("Pass mode estimates, with no text, for bids.") cryptic. What fixed them:

- **One job in the purpose sentence.** The first sentence names the default job; the mode sentence names the other: "Compare two versions of a document and show what changed, saved as TXT. … For two to four bids pass mode estimates." On `compare` this alone moved purpose from 4 to 5 on every run, 4.2 to 4.6 on `/mcp` and 4.3 to 4.6 on `/mcp/claude`. Keeping both jobs and adding only the fallback sentence scored 4.1 on both.
- **"For <case> pass mode <value>."** reads better to the judge than "Pass mode <value>, with no text, for <case>." The schema's own `text` description already says it is not used with the mode.
- **A when-not sentence** on `compare` ("not to proofread"), `cluster` ("not to summarize a chat") and `find_source` ("Use it to cite, not to summarize.").
- **`cluster`'s line limit inside the panel step** ("The user pastes 2 to 120 lines there") instead of a trailing sentence: the judge had marked its order as scattered (concise 3).
- **The fallback sentence**, "If no panel shows, give the user the webUrl.", on `attention`, `compare` and the focused `extract`. With one job in the purpose, it took `compare` from 4.6 to 4.8.

Closest to the line now: `clip` on `/mcp` (4.5, settled on 5 runs: 4.2 4.5 4.2 4.5 4.5) and `extract` on `/mcp/claude` (4.5, settled on 5 runs: 4.3 4.3 4.5 4.5 4.5). `cutout`, `find_source` and `read_aloud` on `/mcp` are at 4.5 on 3 runs that all pass.

#### /mcp, judge median of 3, or 5 when the runs straddle 4.5

| Tool | Rules | Rules lowest | Judge median | Runs | Judge lowest |
| --- | --- | --- | --- | --- | --- |
| open_tool | 4.8 | behavior 4 | 4.8 | 4.8 4.8 4.5 | params 4 |
| private_copy | 4.8 | usage 4 | 4.6 | 4.6 4.8 4.6 | behavior 4 |
| attention | 5.0 | complete 5 | 4.6 | 4.8 4.8 4.4 4.6 4.6 | usage 4 |
| audiobook | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| blur_faces | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| caption | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.5 | behavior 4 |
| charts | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.8 | behavior 4 |
| clean_audio | 5.0 | complete 5 | 4.6 | 4.8 4.6 4.5 | behavior 4 |
| clean_contacts | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| client_check | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| clip | 5.0 | complete 5 | 4.5 | 4.2 4.5 4.2 4.5 4.5 | behavior 4 |
| cluster | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.8 | behavior 4 |
| compare | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| cutout | 5.0 | complete 5 | 4.5 | 4.5 4.5 4.7 | behavior 4 |
| dumpling | 5.0 | complete 5 | 4.6 | 4.8 4.6 4.6 | behavior 4 |
| edit_audio | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| erase | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| extract | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| fill_forms | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| find_sound | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| find_source | 5.0 | complete 5 | 4.5 | 4.5 4.8 4.5 | purpose 4 |
| find_tool | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| fit_thread | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| listening_queue | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| missing_receipts | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| product_photos | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| read_aloud | 5.0 | complete 5 | 4.5 | 4.5 4.5 4.7 | behavior 4 |
| redact | 5.0 | complete 5 | 4.7 | 4.6 4.9 4.7 | behavior 4 |
| searchable_pdf | 5.0 | complete 5 | 4.6 | 4.9 4.6 4.6 | behavior 4 |
| speaker_turns | 5.0 | complete 5 | 4.6 | 4.6 4.8 4.5 | behavior 4 |
| spreadsheet | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.8 | behavior 4 |
| support_ticket | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| takes | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| trace | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| transcribe_audio | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| translate_subtitles | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.8 | behavior 4 |
| upscale | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| whiteboard | 5.0 | complete 5 | 4.6 | 4.6 4.8 4.4 4.6 4.6 | behavior 4 |
| youtube_transcript | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |

#### /mcp/claude, judge median of 3, or 5 when the runs straddle 4.5

| Tool | Rules | Rules lowest | Judge median | Runs | Judge lowest |
| --- | --- | --- | --- | --- | --- |
| private_copy | 4.8 | usage 4 | 4.8 | 4.8 4.8 4.5 | params 4 |
| transcribe_audio | 4.8 | behavior 4 | 4.8 | 4.8 4.5 4.8 | params 4 |
| clean_contacts | 5.0 | complete 5 | 4.8 | 4.8 4.6 4.8 | params 4 |
| client_check | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.6 | params 4 |
| cluster | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| compare | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| extract | 5.0 | complete 5 | 4.5 | 4.3 4.3 4.5 4.5 4.5 | purpose 4 |
| fill_forms | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| find_source | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.3 4.8 4.5 | behavior 4 |
| find_tool | 5.0 | complete 5 | 4.8 | 4.8 4.9 4.6 | params 4 |
| fit_thread | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| missing_receipts | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| open_tool | 5.0 | complete 5 | 4.7 | 4.9 4.7 4.6 | params 4 |
| redact | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.7 | behavior 4 |
| spreadsheet | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.8 | behavior 4 |
| support_ticket | 5.0 | complete 5 | 4.8 | 4.5 4.8 4.8 | params 4 |

#### local stdio, judge median of 3, or 5 when the runs straddle 4.5

| Tool | Rules | Rules lowest | Judge median | Runs | Judge lowest |
| --- | --- | --- | --- | --- | --- |
| image_info | 4.5 | concise 4 | 4.7 | 4.7 4.5 4.7 | params 3 |
| redact | 4.7 | concise 4 | 4.8 | 4.8 4.8 4.8 | params 4 |
| clean_audio | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| convert_image | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| cutout | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| ocr | 5.0 | complete 5 | 4.6 | 4.6 4.7 4.5 | behavior 4 |
| speak | 5.0 | complete 5 | 4.7 | 4.7 4.7 4.8 | behavior 4 |
| transcribe | 5.0 | complete 5 | 4.6 | 4.6 4.6 4.6 | behavior 4 |
| upscale | 5.0 | complete 5 | 4.8 | 4.8 4.8 4.8 | params 4 |
| youtube_transcript | 5.0 | complete 5 | 4.6 | 4.8 4.6 4.5 | behavior 4 |

Overlapping pairs before #26 (17 on `/mcp`): product_photos/grab, edit_audio/clip, find_sound/clip, find_screenshot/extract, youtube_transcript/caption, redact/client_check, extract/charts, bleep/clean_audio, read_aloud/open_tool, cutout/erase, clip_proof/find_sound, clip/takes, blur_faces/erase, read_aloud/listening_queue, edit_audio/clean_audio, compare/client_check, spreadsheet/charts. Now: none on any server.

## The judge

`--judge` sends each tool to `claude -p` with the spec's tool prompt and user template, verbatim, and the server list to its coherence prompt. The prompts are fetched from the spec repository at the pinned commit and cached in `dist/tool-grade/`. Answers are cached by definition hash in `dist/tool-grade/judge/<model>/`, so a rerun only asks about tools whose text changed. The hash covers the name, title, description, input and output schemas, annotations and the server's sibling list. The judge sees that list, so the same text on `/mcp` (45 siblings) and `/mcp/claude` (17) is two different questions. Until December 2026 the list was left out, and a focused tool whose text matched `/mcp` reused the `/mcp` answers.

One judge run moves an unchanged tool by 0.12 on average and up to 0.3, and many tools sit right at 4.45, which rounds to 4.5. So a tool's judge score is the **median of 3 independent runs** (`--runs`). When those runs straddle the bar (one under 4.5, one at or above), the tool gets two more and its score is the median of 5 (`--settle 5`, the default; `--settle 0` turns it off). A tool whose three runs all pass or all fail is settled already, so the extra calls go only where the outcome was a coin toss: 6 of 64 hosted tools in pass 7. The table shows each run, and the summary line gives the mean and largest spread. The median run's dimension scores and reasons are the ones shown with `-v`.

The spec's template has a placeholder with braces inside it, `{inputSchema JSON | "{}"}`. Until December 2026 the grader never filled it, so the judge saw no tool's arguments. That cost tools with arguments a point on parameters. The grader now fills placeholders by their exact text, and fails if one is left. The cache hash includes a message version, so answers to the old prompt no longer count. The calibration numbers above were measured before the fix. Each `claude -p` call is a heavy job: take a slot first. The judge runs outside the repo so project instructions do not reach it. The default model is `sonnet`; pass `--model` to change it, and recalibrate if you do.

## What the rules cannot see

- Rules can be satisfied by wording that a reader would not find helpful. The judge is the check on that: run it after a large rewording.
- Completeness of the tool set and tool count are not description problems. 46 calls on `/mcp` cost a point of coherence that no wording can win back. Seven merges cut it to 39 ([calls with a mode](mcp-tools.md#calls-with-a-mode)), still in the spec's 26 to 49 band, so the count score stays 2 until `/mcp` lists 25 calls or fewer. The focused edition went from 18 to 16, in the 16 to 25 band (3).
