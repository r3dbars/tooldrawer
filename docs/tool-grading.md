# Grading MCP tool descriptions

An agent picks a ToolDrawer call from `tools/list` alone. MCP directories grade those definitions, and the grade decides where a server ranks. `npm run tools:grade` grades ours the same way, on every live server, and flags tools an agent could confuse.

```sh
npm run tools:grade                          # /mcp, /mcp/claude, every hosted call (`all`), and the local stdio server
npm run tools:grade -- --server local -v     # one server, with the reason for every lost point
npm run tools:grade -- --url https://tooldrawer.app/mcp   # a live endpoint
npm run tools:grade -- --check               # exit 1 below 4.5 or on any overlap
npm run tools:grade -- --json                # machine-readable grades, coverage gaps and blockers
npm run tools:grade -- --judge               # also ask claude -p, median of 3 runs, or 5 when they straddle 4.5 (heavy job: take a slot first)
npm run tools:grade -- --judge --offline     # report the cached judge runs only, with no new calls
```

The bar: **every live tool scores at least 4.5 of 5, and every near-sibling pair is told apart on both sides.** Live call names come from the registry and the local catalog ([scripts/tool-grade/expected.mjs](../scripts/tool-grade/expected.mjs)), not a second hardcoded list. `tools/list` on `/mcp` and `/mcp/claude` stops at the direct-list cap; `all` still grades every hosted call, and a missing live call or a retired name on a live server fails even without `--check`. [tests/tool-grade.test.mjs](../tests/tool-grade.test.mjs) holds both hosted endpoints and `all` to the 4.5 bar in `npm run check`. [tests/grade-tools.test.mjs](../tests/grade-tools.test.mjs) holds the CLI, empty lists, coverage gaps and exit codes. `packages/tooldrawer/test/mcp-quality.test.mjs` holds the local server to it.

| Exit | Meaning |
| --- | --- |
| 0 | Every graded live call meets the bar when `--check` is set; the live catalog is complete |
| 1 | A live call is missing, a retired name is still listed, `--check` saw a score below `--min` or an overlapping near pair |
| 2 | Bad arguments, an unknown server, or a file/URL that did not load |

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

A pair is a **near sibling** when an agent could pick either tool for the same request: the same kind of input and a similar kind of result. `NEAR_SIBLINGS` in the rubric lists them, such as `edit_video` and `add_captions`, or `find_tool` and `open_tool`. Pairs whose own text reads alike are added automatically: TF-IDF cosine similarity of at least 0.22 between descriptions, leaving out sentences that point to a sibling, or purpose sentences sharing 40% of their words.

A near pair is **told apart** only when each side has a sentence such as "For captions use add_captions." that names the other. A pair whose descriptions are 0.5 alike overlaps whatever the pointers say.

## Calibration

The rules were tuned on the text the directory actually graded: `tools/list` from `https://tooldrawer.app/mcp` on 2026-12-18, scored at 16:55 UTC that day. That text and the directory's per-tool numbers are frozen in [tests/fixtures/tool-grade-calibration.json](../tests/fixtures/tool-grade-calibration.json). A test fails if the rules stop grading it B, drift more than 0.3 from its overall or minimum, average more than 0.35 off per tool, or stop finding `erase` the weakest tool. That keeps the grader from going soft.

All numbers are out of 5. "Rules" is `npm run tools:grade`; "judge" is `--judge` with `sonnet`.

| Grader | Text graded | Mean | Min | Tool quality | Coherence | Overall |
| --- | --- | --- | --- | --- | --- | --- |
| Directory (published) | production, 2026-12-18 | 3.8 | 2.8 | 3.4 B | 2.8 | **3.2 B** |
| Rules | production | 3.7 | 2.7 | 3.3 B | 2.5 | **3.1 B** |
| Judge | production | 3.4 | 2.7 | 3.1 B | 2.5 | **2.9 C** |

Per tool, against the directory: the rules are off by 0.26 on average and the judge by 0.45. Both correlate with it about equally (0.49 and 0.48): single LLM grades are noisy. Re-judging 15 unchanged tools moved them by 0.12 on average and up to 0.3. All three put `erase` at or near the bottom. The judge is the strictest of the three, so a pass on the judge is the harder bar.

## Why the call sentence reads this way

The judge kept scoring tools 4 on purpose, with one reason in different words: the tool's job is to transcribe or compare, but the call only opens a panel. So six wordings of the sentence that follows the purpose were each judged three times on the same six tools of an earlier catalog.

| Pattern | Call sentence, after the purpose sentence | Tools ≥ 4.5 (of 6) | Runs under 4.5 (of 18) |
| --- | --- | --- | --- |
| A | "…, in an interactive panel. Call with {}: it returns the panel's webUrl and processes nothing itself. The user picks … there; it is processed and kept on the device until saved or sent." | 4 | 7 |
| B | "…: this call opens the panel that does it on the user's device and returns its webUrl." | 4 | 6 |
| F | "…, in a panel on the user's device. This call opens that panel and returns its webUrl; it processes nothing itself." | 3 | 8 |
| V4 | "… This call opens the panel where the user does this, and processes nothing itself." | 4 | 9 |
| C | "… This call opens the panel where the user does this on their own device … The user picks … there; nothing is processed before that, and the result stays on the device until saved or sent." | 6 | 2 |
| **C6 (shipped)** | "… This call opens the panel where the user does this on their own device: call with {}. The user picks … there; nothing runs before that, and the result stays on the device until saved or sent." | **6** | **0** |

The words that cost the point were "processes nothing itself" right after a purpose sentence that does process something: the judge read the pair as a purpose the call does not carry out. Saying where the user does the job, and that nothing runs until they pick input, is the same truth without the contradiction.

Keep **one job in the purpose sentence** too. The judge read a first sentence that named two jobs as a muddled purpose. Naming only the main one moved purpose from 4 to 5 on every run.

## The judge

`--judge` sends each tool to `claude -p` with the spec's tool prompt and user template, verbatim, and the server list to its coherence prompt. The prompts are fetched from the spec repository at the pinned commit and cached in `dist/tool-grade/`. Answers are cached by definition hash in `dist/tool-grade/judge/<model>/`, so a rerun only asks about tools whose text changed. The hash covers the name, title, description, input and output schemas, annotations and the server's sibling list. The judge sees that list, so the same text next to different siblings is a new question.

One judge run moves an unchanged tool by 0.12 on average and up to 0.3, and many tools sit right at 4.45, which rounds to 4.5. So a tool's judge score is the **median of 3 independent runs** (`--runs`). When those runs straddle the bar (one under 4.5, one at or above), the tool gets two more and its score is the median of 5 (`--settle 5`, the default; `--settle 0` turns it off). A tool whose three runs all pass or all fail is settled already, so the extra calls go only where the outcome was a coin toss. The report shows each run, and the summary line gives the mean and largest spread. The median run's dimension scores and reasons are the ones shown with `-v`.

The judge's calibration scores above came from an earlier prompt that left out each tool's arguments. Each `claude -p` call is a heavy job: take a [slot](agent-loop.md#heavy-job-slots) first. The judge runs outside the repo so project instructions do not reach it. The default model is `sonnet`; pass `--model` to change it, and recalibrate if you do.

## What the rules cannot see

- Rules can be satisfied by wording that a reader would not find helpful. The judge is the check on that: run it after a large rewording.
- Tool count and completeness of the tool set are not description problems. Both hosted endpoints sit in the 3 to 15 band, which scores 5. A sixteenth call would drop the count to 3.
