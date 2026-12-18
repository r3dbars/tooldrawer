# Grading MCP tool descriptions

An agent picks a ToolDrawer call from `tools/list` alone. MCP directories grade those definitions, and the grade decides where a server ranks. `npm run tools:grade` grades ours the same way, on all three servers, and flags tools an agent could confuse.

```sh
npm run tools:grade                          # /mcp, /mcp/claude and the local stdio server
npm run tools:grade -- --server local -v     # one server, with the reason for every lost point
npm run tools:grade -- --url https://tooldrawer.app/mcp   # a live endpoint
npm run tools:grade -- --check               # exit 1 below 4.5 or on any overlap
npm run tools:grade -- --judge               # also ask claude -p, median of 3 runs (heavy job: take a slot first)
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

Before is `origin/dev` at `920261d6`; after is this branch. "≥ 4.5" counts tools at or above the bar.

| Server | Before: rules mean / min, ≥ 4.5 | Before: judge mean / min, ≥ 4.5 | After: rules mean / min, ≥ 4.5 | After: judge mean / min, ≥ 4.5 | Overlapping pairs |
| --- | --- | --- | --- | --- | --- |
| `/mcp` (46) | 4.3 / 3.4, 17 | 4.1 / 3.5, 3 | 5.0 / 4.7, 46 | 4.5 / 3.9, 39 | 17 → 0 |
| `/mcp/claude` (18) | 4.3 / 3.4, 8 | 4.0 / 3.5, 0 | 5.0 / 4.7, 18 | 4.3 / 3.9, 11 | 2 → 0 |
| local stdio (10) | 4.7 / 4.2, 8 | 4.8 / 4.5, 10 | 4.9 / 4.5, 10 | 4.7 / 4.5, 10 | 4 → 0 |

The judge still puts seven `/mcp` tools and seven `/mcp/claude` tools under 4.5. Most score 5 on purpose and usage and 4 elsewhere, which rounds to exactly 4.5, so noise decides them. Its recurring reasons:

- No output schema, so "the response shape beyond webUrl" is undescribed (completeness 3 or 4). A documented `outputSchema` would answer this, but it adds about 9 KB to `tools/list` and hosts validate results against it. That is an owner decision.
- With 46 calls there is always another sibling it wants contrasted (purpose 4). The focused edition drops pointers to calls it does not serve, so its `transcribe_audio`, `extract` and `find_source` lose the alternatives the judge asks for.
- Tools that take chat text (`fit_thread`, `redact`, `audiobook`) get parameters 3: the judge wants the text path's result spelled out.

#### /mcp

| Tool | Before rules | Before judge | After rules | After judge | After judge lowest |
| --- | --- | --- | --- | --- | --- |
| fit_thread | 4.1 | 3.6 | 4.8 | 3.9 | params 3 |
| fill_forms | 4.0 | 3.5 | 5.0 | 4.2 | purpose 4 |
| find_source | 4.5 | 3.9 | 5.0 | 4.2 | purpose 4 |
| open_tool | 4.4 | 3.8 | 5.0 | 4.2 | purpose 4 |
| audiobook | 4.6 | 4.3 | 5.0 | 4.3 | params 3 |
| redact | 4.0 | 3.8 | 5.0 | 4.3 | params 3 |
| upscale | 4.5 | 4.4 | 5.0 | 4.3 | usage 4 |
| attention | 4.1 | 3.8 | 5.0 | 4.5 | behavior 4 |
| bleep | 4.3 | 4.2 | 5.0 | 4.5 | behavior 4 |
| blur_faces | 4.2 | 4.2 | 5.0 | 4.5 | behavior 4 |
| caption | 4.3 | 4.1 | 5.0 | 4.5 | behavior 4 |
| clean_audio | 4.3 | 4.1 | 5.0 | 4.5 | behavior 4 |
| client_check | 3.4 | 3.8 | 5.0 | 4.5 | behavior 4 |
| clip | 4.3 | 4.3 | 5.0 | 4.5 | behavior 4 |
| clip_proof | 4.2 | 4.4 | 5.0 | 4.5 | behavior 4 |
| cluster | 4.5 | 3.8 | 5.0 | 4.5 | behavior 4 |
| compare | 3.8 | 4.1 | 5.0 | 4.5 | behavior 4 |
| compare_estimates | 4.5 | 4.0 | 5.0 | 4.5 | behavior 4 |
| cutout | 4.3 | 4.4 | 5.0 | 4.5 | behavior 4 |
| dumpling | 4.5 | 4.4 | 5.0 | 4.5 | behavior 4 |
| edit_audio | 4.2 | 4.1 | 5.0 | 4.5 | behavior 4 |
| erase | 4.0 | 4.4 | 5.0 | 4.5 | behavior 4 |
| extract | 4.3 | 4.1 | 5.0 | 4.5 | behavior 4 |
| feedback | 4.5 | 4.3 | 5.0 | 4.5 | behavior 4 |
| find_screenshot | 4.3 | 3.9 | 5.0 | 4.5 | behavior 4 |
| find_sound | 4.3 | 4.4 | 5.0 | 4.5 | behavior 4 |
| handwriting | 4.5 | 3.9 | 5.0 | 4.5 | behavior 4 |
| listening_queue | 4.1 | 3.9 | 5.0 | 4.5 | behavior 4 |
| missing_receipts | 4.5 | 4.3 | 5.0 | 4.5 | behavior 4 |
| private_copy | 4.5 | 4.2 | 5.0 | 4.5 | behavior 4 |
| product_photos | 4.3 | 4.2 | 5.0 | 4.5 | behavior 4 |
| read_aloud | 4.6 | 4.0 | 5.0 | 4.5 | behavior 4 |
| searchable_pdf | 4.5 | 4.4 | 5.0 | 4.5 | behavior 4 |
| speaker_turns | 4.5 | 3.9 | 5.0 | 4.5 | behavior 4 |
| spreadsheet | 4.3 | 4.2 | 5.0 | 4.5 | behavior 4 |
| support_ticket | 4.0 | 3.9 | 5.0 | 4.5 | behavior 4 |
| trace | 4.2 | 4.3 | 5.0 | 4.5 | behavior 4 |
| transcribe_audio | 4.7 | 4.6 | 4.7 | 4.5 | behavior 4 |
| translate_subtitles | 4.4 | 4.2 | 5.0 | 4.5 | behavior 4 |
| youtube_transcript | 4.2 | 3.8 | 5.0 | 4.5 | params 3 |
| grab | 3.6 | 4.6 | 5.0 | 4.6 | behavior 4 |
| takes | 4.5 | 3.9 | 5.0 | 4.6 | behavior 4 |
| whiteboard | 4.6 | 3.9 | 5.0 | 4.6 | behavior 4 |
| charts | 4.7 | 4.6 | 5.0 | 4.7 | params 4 |
| clean_contacts | 4.3 | 3.7 | 5.0 | 4.7 | params 4 |
| find_tool | 4.4 | 4.2 | 5.0 | 4.8 | params 4 |

Overlapping pairs before (17): product_photos/grab, edit_audio/clip, find_sound/clip, find_screenshot/extract, youtube_transcript/caption, redact/client_check, extract/charts, bleep/clean_audio, read_aloud/open_tool, cutout/erase, clip_proof/find_sound, clip/takes, blur_faces/erase, read_aloud/listening_queue, edit_audio/clean_audio, compare/client_check, spreadsheet/charts. After (0): none.

#### /mcp/claude

| Tool | Before rules | Before judge | After rules | After judge | After judge lowest |
| --- | --- | --- | --- | --- | --- |
| fill_forms | 4.0 | 3.5 | 5.0 | 3.9 | complete 3 |
| find_source | 4.1 | 3.7 | 5.0 | 3.9 | complete 3 |
| fit_thread | 4.1 | 3.6 | 4.8 | 3.9 | params 3 |
| open_tool | 4.5 | 3.9 | 5.0 | 3.9 | params 3 |
| transcribe_audio | 4.2 | 4.0 | 4.7 | 3.9 | complete 3 |
| extract | 4.5 | 3.8 | 5.0 | 4.0 | purpose 4 |
| spreadsheet | 4.7 | 4.2 | 5.0 | 4.1 | complete 3 |
| client_check | 3.4 | 3.8 | 5.0 | 4.5 | behavior 4 |
| cluster | 4.5 | 3.8 | 5.0 | 4.5 | behavior 4 |
| compare | 3.8 | 4.1 | 5.0 | 4.5 | behavior 4 |
| compare_estimates | 4.5 | 4.0 | 5.0 | 4.5 | behavior 4 |
| feedback | 4.5 | 4.3 | 5.0 | 4.5 | behavior 4 |
| missing_receipts | 4.5 | 4.3 | 5.0 | 4.5 | behavior 4 |
| private_copy | 4.5 | 4.2 | 5.0 | 4.5 | behavior 4 |
| redact | 4.0 | 4.3 | 5.0 | 4.5 | behavior 4 |
| support_ticket | 4.0 | 3.9 | 5.0 | 4.5 | behavior 4 |
| clean_contacts | 4.3 | 3.7 | 5.0 | 4.7 | params 4 |
| find_tool | 4.4 | 4.2 | 5.0 | 4.8 | params 4 |

Overlapping pairs before (2): redact/client_check, compare/client_check. After (0): none.

#### local stdio

| Tool | Before rules | Before judge | After rules | After judge | After judge lowest |
| --- | --- | --- | --- | --- | --- |
| ocr | 5.0 | 4.5 | 5.0 | 4.5 | params 3 |
| youtube_transcript | 4.7 | 4.5 | 4.8 | 4.5 | behavior 4 |
| clean_audio | 4.9 | 4.9 | 5.0 | 4.6 | params 3 |
| convert_image | 4.2 | 4.8 | 5.0 | 4.6 | behavior 4 |
| image_info | 4.5 | 4.7 | 4.5 | 4.7 | params 3 |
| redact | 4.3 | 4.8 | 4.7 | 4.8 | params 4 |
| transcribe | 4.6 | 4.9 | 5.0 | 4.8 | params 4 |
| upscale | 4.9 | 4.6 | 5.0 | 4.8 | params 4 |
| cutout | 4.9 | 4.9 | 5.0 | 4.9 | params 4 |
| speak | 5.0 | 4.9 | 5.0 | 4.9 | params 4 |

Overlapping pairs before (4): ocr/redact, transcribe/clean_audio, convert_image/image_info, upscale/convert_image. After (0): none.


## The judge

`--judge` sends each tool to `claude -p` with the spec's tool prompt and user template, verbatim, and the server list to its coherence prompt. The prompts are fetched from the spec repository at the pinned commit and cached in `dist/tool-grade/`. Answers are cached by definition hash in `dist/tool-grade/judge/<model>/`, so a rerun only asks about tools whose text changed. The hash covers the name, title, description, input and output schemas and annotations.

One judge run moves an unchanged tool by 0.12 on average and up to 0.3, and many tools sit right at 4.45, which rounds to 4.5. So a tool's judge score is the **median of 3 independent runs** (`--runs`). The table shows each run, and the summary line gives the mean and largest spread. The median run's dimension scores and reasons are the ones shown with `-v`. Run 1 keeps the earlier cache name, so older answers still count as one run. Each `claude -p` call is a heavy job: take a slot first. The judge runs outside the repo so project instructions do not reach it. The default model is `sonnet`; pass `--model` to change it, and recalibrate if you do.

## What the rules cannot see

- Rules can be satisfied by wording that a reader would not find helpful. The judge is the check on that: run it after a large rewording.
- Completeness of the tool set and tool count are not description problems. 46 calls on `/mcp` cost a point of coherence that no wording can win back. See the merge proposal in the PR that added this page.
