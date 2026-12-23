# Can people find ToolDrawer without knowing its name?

## Check tool selection locally

`node tests/discovery-bench.mjs --set <set>` scores `find_tool`'s search on one fixture set. Add `--verbose` to list the misses. Each set holds unbranded English requests for every live tool in `tests/<set>/<tool id>.json`: ten each, or five to ten in sets that dropped duplicates. A set may also hold `unsupported.json`: requests no tool can do. One of those passes only when search lists no ready tool and gives an `unsupported` label, so the agent can say so instead of offering a loosely related tool. **Top-1** counts requests where the intended tool ranks first, **top-3** where it is anywhere in the first three. An unsupported request counts the same for both.

| Set | What it is | Status |
| --- | --- | --- |
| `queries` | The first ten requests per tool, mostly short. | Training |
| `holdout` | Held back for the first evaluation, then reviewed during tuning. | Training |
| `adversarial-dev` | Agent-style `find_tool` queries plus 70 unsupported requests. | Training |
| `dev-2`, `dev-3` | Half agent-style, half plain requests, plus unsupported ones. Each was scored once before tuning on it. | Training |
| `holdout-v2`, `adversarial` | First sealed round, written December 2026. Scored once at `780f541b`. | Training since then |
| `holdout-v3`, `adversarial-v2` | Second sealed round. Scored once at `358da25c`. | Training since then |
| `dev-4` to `dev-8` | Written between rounds two and three by `claude -p` and `codex exec`: plain (`dev-4`, `dev-5`, `dev-7`, `dev-8`) and agent-style (`dev-6`), plus unsupported requests. `dev-7` and `dev-8` were written as different people, with near duplicates of other sets dropped. Each was scored once before tuning on it. | Training |
| `dev-9`, `dev-10` | Plain requests. `dev-10` was written December 21, 2026 for the five current tools (ten each, 25 unsupported) and scored 94.7% (71/75) once before training on it. | Training |

Reframe Video joined every set on December 22, 2026 with ten requests each (160). They were scored once before the word model or the shape rule in `src/worker/catalog.js` saw them: 141/160 (88.1%). They have been training data since, so their later scores are not an independent result. Twenty more requests, written after the first round of rule fixes, scored 13/20 and then 17/20 once `9x16`, `16x9` and similar spellings were read. The 1,946 older requests kept the same first answer throughout.

Plain sets (`holdout*`) are requests from people, of varying length. Agent-style sets (`adversarial*`) are written the way agents call `find_tool`: terse keyword strings, long task sentences with file paths, near-miss words, constraints such as offline or free, several wants in one request, typos and trade jargon. Their unsupported requests are near-miss file jobs (PDF to Word, compressing, voice cloning) and jobs outside the drawer (flights, code, math).

`npm run check` runs every set with `--check` and the per-set minimums in `DISCOVERY_SETS` ([tests/discovery-sets.mjs](../tests/discovery-sets.mjs)), and `--scores` writes score records (`discovery` check; `top1_rate`, `top3_rate` with a set prefix such as `adversarial_`, and `<prefix>unsupported_rate`). `npm run score -- compare <base> <head>` compares them.

## Score every search surface

`node tests/search-surfaces.mjs --set <fresh|sealed>` scores one labelled set on hosted `find_tool`, the search box on the website and in the chat panel (one shared ranker), and the CLI's "did you mean" hint.

- **Top-1** and **top-3** count requests a tool can do.
- **Refused** counts doable requests told that no tool fits. In the search box the five tools stay listed under that note.
- **Wrong offers** counts requests no tool can do that got a tool with no such note.

| Set | What it is |
| --- | --- |
| `fresh` | 229 requests written December 21, 2026 without sight of the ranking code or older sets: plain, short, misspelled and indirect, 25 in other languages, 64 no tool can do. Its misses informed the changes below, so it is a tuning set now. `--verbose=<surface>` lists misses from its tune half only. |
| `sealed` | 240 requests written the same day, after the last ranker change, by separate `claude -p` and `codex exec` processes that saw one public line per tool: 120 plain, 60 agent-style, 60 no tool can do. Four of its requests also appear word for word in older training sets. |

The sealed set is the honest number. Before is `d0c37bb8`. After was scored once at `10a4921a`, then again once a code review had fixed refusals it found with its own requests. That second run changed one figure: the search box refused 28, not 26. No one read or tuned on the misses.

| Sealed set, 240 requests | Top-1 | Top-3 | Refused | Wrong offers |
| --- | ---: | ---: | ---: | ---: |
| Hosted `find_tool`, before | 93.9% (169/180) | 96.1% | 6/180 | 2/60 |
| Hosted `find_tool`, after | **97.8% (176/180)** | 99.4% | 1/180 | 3/60 |
| Website search box, before | 72.2% (130/180) | 83.3% | 17/180 | 18/60 |
| Panel switcher, before | 87.2% (157/180) | 93.9% | 8/180 | 23/60 |
| Panel library, before | 38.9% (70/180) | 38.9% | 109/180 | 2/60 |
| Website and panel search box, after | **90.0% (162/180)** | 95.6% | 28/180 | 8/60 |
| CLI hint, before and after | 0% (0/180) | 0% | 180/180 | 0/60 |

Two results went the wrong way. Hosted `find_tool` offered a tool for one more impossible request. The search box says "No clear match" for more doable requests than the old panel switcher did (28 against 8), with every tool still listed under the note.

| Fresh set, 204 English requests | Top-1 | Top-3 | Refused | Wrong offers |
| --- | ---: | ---: | ---: | ---: |
| Hosted `find_tool`, before | 78.6% (110/140) | 80.0% | 26/140 | 7/64 |
| Hosted `find_tool`, after | 97.9% (137/140) | 98.6% | 2/140 | 1/64 |
| Website search box, before | 71.4% (100/140) | 79.3% | 18/140 | 23/64 |
| Panel switcher, before | 67.9% (95/140) | 82.9% | 16/140 | 28/64 |
| Panel library, before | 32.9% (46/140) | 32.9% | 91/140 | 3/64 |
| Website and panel search box, after | 86.4% (121/140) | 95.0% | 27/140 | 6/64 |
| CLI hint, before and after | 17.9% (25/140) | 17.9% | 115/140 | 0/64 |

The CLI hint corrects a mistyped command. It reads one or two words, so it says nothing for a whole request. Search reads English: of the 25 requests in other languages `find_tool` answers 2, and its reply to the rest lists what all five tools make.

`tests/search-surfaces.test.mjs` runs both sets in `npm test` with a floor just under each score.

### Adding Remove Fillers & Pauses

Remove Fillers & Pauses joined on December 22, 2026 with ten requests in each of the 16 training sets. Hosted `find_tool` ranks all 160 first, but the word model trained on them. With each set left out of the model in turn, it ranks 157 of 160 first. The website and panel search box, which has no word model, ranks 133 of 160 first. Its phrase rules were tuned on these requests.

The `sealed` set has no Remove Fillers & Pauses requests, so it shows only what the sixth tool cost the other five: nothing on either surface (176/180 and 162/180 first, 3/60 and 8/60 wrong offers, as before). It was run several times during this work and its misses were never read. On `fresh`, hosted top-1 went from 137 to 136 of 140. An independent score for Remove Fillers & Pauses needs a new sealed set.

A video named as the input is not a sign of Remove Fillers & Pauses’ job. The ranker needs a request to cut what was said, and the word model may not offer the tool unless a video or a spoken filler is named. Cutting words from sound alone gets `audio-words`, which points to Clean Up Audio for pauses.

### Homepage tool regressions

Run `node --test tests/launch-discovery.test.mjs` to check each tool in `websiteApps` separately. The test pools that tool’s requests across the word model’s training sets and ranks them against the full catalog. Each homepage tool must rank first at least 98% of the time and in the first three at least 99%. This check runs in `npm run check` alongside the per-set checks. Training results measure regressions. Report independent evaluation results separately.

### How the sets were written

A separate `claude -p` process wrote each new set from the public MCP description of every tool and a short brief, without the ranker or the older fixtures in view. From the third round on, [scripts/write-discovery-set.mjs](../scripts/write-discovery-set.mjs) does this with separate `claude -p` and `codex exec` processes, each with no tools and no MCP servers, and `--assemble` takes requests from each writer in turn and drops any phrase already in another set. Every label was reviewed by hand against the tool descriptions. Exact duplicates of another set were rewritten in the first round and dropped in later sets, so no phrase appears twice. The sets were committed, with their baseline scores in the commit message, before any ranker change.

### The rule for honest numbers

A set you tune on becomes a training set. Report numbers from sets that were scored only after the last ranker change, and say which sets were seen during tuning. To measure again after more tuning, write a new set the same way (`tests/<name>/` and one entry in [tests/discovery-sets.mjs](../tests/discovery-sets.mjs), which every gate reads) and commit it before changing the ranker. Add a retired set to `TRAINING_SETS` in `scripts/build-search-model.mjs` only after it has been scored.

### Results with the earlier, larger catalog

These sets were scored when ToolDrawer had about 44 tools. They keep their history here. The scores for the five current tools are [above](#score-every-search-surface).

Each row is the first score of a set taken after the last change to the search, from `node tests/discovery-bench.mjs --set <set> --quiet`. Baselines are from the commit that added the set, before any change it informed.

| Set | Scored at | Top-1 before | Top-1 after | Top-3 after | Unsupported after |
| --- | --- | ---: | ---: | ---: | ---: |
| `holdout-v2` | `780f541b` | 71.6% | 94.8% (417/440) | 96.8% | n/a |
| `adversarial` | `780f541b` | 64.5% | 97.8% (499/510) | 98.4% | 67/70 |
| `holdout-v3` | `358da25c` | 95.0% | 96.6% (403/417) | 98.6% | n/a |
| `adversarial-v2` | `358da25c` | 96.3% | 97.2% (449/462) | 97.6% | 54/60 |

The goal of 95% top-1 on agent-style requests is met on both sealed rounds. The goal of 98% top-1 on held-out plain requests is not: the best sealed score is 96.6%. Training sets now score 98% to 100% because the word model has seen them, so they only catch regressions.

Two fresh training sets were also scored once before tuning on them: `dev-2` at 89.8% and `dev-3` at 88.9% with the hand-written vocabulary alone. The word model raised `dev-3` to 95.4% in a leave-one-set-out check. Tuning the vocabulary on one set raised the next fresh set's score very little, so the word model, not more rules, carried the gain.

Five more fresh sets were scored once between rounds two and three, each at the commit before the changes it informed (top-1 on tool requests; unsupported separately):

| Set | Scored at | Tools top-1 | Tools top-3 | Unsupported | Tools top-1 at `dev` |
| --- | --- | ---: | ---: | ---: | ---: |
| `dev-4` (plain) | `c8a45aa8` | 95.2% (419/440) | 96.6% | 31/37 | 94.8% |
| `dev-5` (plain) | `5ec9f807` | 97.3% (428/440) | 97.7% | 34/39 | 95.2% |
| `dev-6` (agent) | `5ec9f807` | 96.8% (426/440) | 98.0% | 53/60 | 94.1% |
| `dev-7` (plain) | `7aee6470` | 97.0% (427/440) | 98.4% | 26/28 | 92.7% |
| `dev-8` (plain) | `5ba89a43` | 97.7% (430/440) | 98.6% | 32/34 | 93.2% |

The last column is the same set on `dev` before this work (`3811ec19` for `dev-4` to `dev-6`, `3f427c1d` for the rest). A leave-one-set-out check (the word model built without the set it scores) gave 98.9% before `dev-4`, while `dev-4` itself scored 95.2% fresh. The older sets share writers and phrasing, so leave-one-set-out flatters; only a fresh set from new writers is an honest number.

Known misses on that second sealed round included requests that mention a side job the drawer lacks ("summarize the expected vs actual result", "for a collage"), which a narrow unsupported rule answered instead of the tool; one-object requests that went to Background Remover instead of Grab Anything; and unsupported requests close to a real tool ("trim the first 10 seconds off intro.mp4", "make an infographic chart").


### How find_tool ranks

`find_tool` calls `searchTools` in [src/worker/find-tool-search.js](../src/worker/find-tool-search.js). It adds the job vocabulary in [src/tools/search-terms.js](../src/tools/search-terms.js) and a word model to the catalog ranker in [src/worker/catalog.js](../src/worker/catalog.js):

1. Misspelled key terms are read as meant ("transcibe", "backgroud"), except real words one letter away.
2. Jobs no tool can finish get an `unsupported` label: the rules in [search-boundary.js](../src/tools/search-boundary.js) and, for `find_tool` only, [search-boundary-more.js](../src/tools/search-boundary-more.js). A rule marked `sideJob` (writing, photo edits) often names only a side request, such as "and summarize it" or "for a collage". It gives way when a tool's own job is named by a strong term and the word model picks that same tool. The answer's note says no tool makes the result and not to open one. Its `instead` list names related tools with what each `makes`, and no link, so an agent does not read them as a way to do the job.
3. Each tool scores the words that point to its job: the input named, the result wanted, actions and trade words.
4. A request of two or more words where no tool shows evidence of its job, only shared words such as "photo" or "pdf", gets `unsupported: "no-tool"`. So does one word that matches nothing, and a request with no Latin letters or digits. That is a missing match, not proof, so the note says "No clear match for this request." and `instead` lists what all five tools make for the agent to judge.
5. A word model gives a second opinion: naive Bayes over the request's words and word pairs, counted from the training sets by `scripts/build-search-model.mjs` into `src/tools/search-model.generated.js`. It replaces the ranker's first choice only when it rates its own pick clearly higher than the ranker's, by a margin that grows for short requests and for ranker picks far ahead of their runner-up. It can also turn a weak match into `no-tool`, or a `no-tool` into a tool, but never overrules a named unsupported rule. After changing a training set or adding a tool, run `node scripts/build-search-model.mjs`; `npm run check` fails while the model is stale.

Two rules in `src/tools/video-intent.js`, `wantsCaptionedVideo` and `wantsVerticalVideo`, name the Add Captions and Reframe Video jobs for `find_tool` and the search box alike. They distinguish the input ("my vertical video") from the desired result ("a vertical video"). Words on the picture mean Add Captions, and a text file means Speech to Text. "Subtitles for my video" could be either, so both are listed. A refusal rule that shares words with these jobs, such as cropping, calls the same two functions instead of keeping its own list.

The word model learns from the same kind of synthetic requests the sets hold, so it measures well on them. Real agent traffic may phrase things differently; the [monthly checks below](#monthly-chatgpt-and-claude-discovery-check) and `find_tool` telemetry are the outside view.

The search boxes on the website and in the chat panel use `rankTools` in [src/tools/intent.js](../src/tools/intent.js): a few phrase rules, then the catalog ranker without the job vocabulary or the word model, to keep the browser bundles within their size budgets. A search moves the likely tools up and never hides one. It shows the message from `search-boundary.js` when no tool does the job, and "No clear match for this request." when the words only brush a tool's listing.

The [250-query discovery audit](search-audit.md) records a separate test of longer requests, including quote checks, silence removal and clipping. It is a record of an earlier catalog and an earlier search box.

## Task pages

Task pages answer one common search with the working tool on the page: `/free-text-to-speech`, `/ai-voiceover`, `/free-transcription`, `/remove-background`, `/remove-background-noise` and `/upscale-small-image`. Each opens one of the five website tools under its own title, description, headline and self-canonical URL. The tool sits under the headline. Below it come short notes on how the tool runs on the device, what the person keeps and its limits, then questions with FAQPage JSON-LD. The sitemap, `llms.txt`, `/tools.json` (`taskPages`) and the matching tool page link to them. Twenty-five narrower guides follow the same format, one job each.

- Paths and link text live in [`src/search-paths.js`](../src/search-paths.js), which the app reads to open the right tool. The copy lives in [`src/search-pages.js`](../src/search-pages.js). [`tests/search-pages.test.mjs`](../tests/search-pages.test.mjs) checks routes, canonicals, order, JSON-LD and cross-links.
- Add a page only for a website tool, and only when the page can do the job the search asks for. Image Upscaler targets small images only. The page states all three input limits before the file picker so people with larger photos can crop first.
- Every claim must stay true of the tool: model sizes from `DOWNLOAD_SIZE` in `src/tools/drawers.js`, formats from the guides, privacy from `/privacy`. Describe other products by behavior only. Answer only questions with real answers.
- In Search Console, inspect the task pages alongside the four launch URLs and record their queries separately.

Every page in the sitemap is linked from the site. Each tool page lists its own guides and the benchmark page under **Guides** in How it works. `/tools` is noindex and lists no guides.

Each guide needs its own facts: a command we ran, a limit from the code or a result we measured on synthetic input. `node --test tests/search-pages.test.mjs` follows links from `/` and fails on a page nothing links to, on JSON-LD that does not parse, and on a guide with under 80% of its text to itself (counted as 5-word sequences found in no other guide).

## Launch day

1. Confirm ownership of `tooldrawer.app` in Google Search Console and Bing Webmaster Tools. Check that both can read the [sitemap](https://tooldrawer.app/sitemap.xml).
2. Inspect `/`, `/voice`, `/transcribe` and `/install` in [Google](https://support.google.com/webmasters/answer/9012289) and [Bing](https://www.bing.com/webmasters/help/url-inspection-55a30305). Record **indexed URLs out of four** per engine. A successful live fetch only proves access. For missing pages, check crawl errors, canonical URLs and indexing directives.
3. Check [robots.txt](https://tooldrawer.app/robots.txt) and CDN rules for Googlebot, Bingbot, [OAI-SearchBot](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt) and [Claude-SearchBot](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler). Crawl access alone says nothing about recommendations.

## After a week, then monthly

Recheck missing URLs. Record the date range and compare the latest 28 complete days with the prior 28 once both windows exist. Mark unavailable data as pending.

- **Google Search Console** — Review Web queries and pages. [Privacy filters and row limits](https://developers.google.com/search/blog/2022/10/performance-data-deep-dive) make the query list incomplete. [Generative AI performance](https://support.google.com/webmasters/answer/16984139) shows AI Overviews and AI Mode clicks and impressions already included in Web totals. Don’t add them twice. Low volume can hide the report.
- **[Bing Search Performance](https://www.bing.com/webmasters/help/search-performance-c680da36)** — Keep combined Web and Chat totals separate from citation counts. Keyword and page breakdowns cover Web traffic only.
- **Impressions** count reported appearances of site links. **Clicks** count clicks through to the site. **CTR** is clicks divided by impressions, undefined at zero impressions. These counts cannot establish unique visitors or completed tasks.
- Separate queries containing “ToolDrawer”, “Tool Drawer” or the domain from other reported queries. For a recurring nonbrand query with impressions but few clicks, check whether the page title and snippet answer the request.

## Bing AI citations

For each window, export [Bing AI Performance](https://www.bing.com/webmasters/help/ai-performance-9f8e7d6c). Record **total citations**, **average unique pages cited per day** and citation counts for the four launch URLs. Select a recurring grounding query and check which page Bing cites for that task.

Bing samples visible citations across Copilot, Bing AI summaries and select partners. Grounding queries summarize the phrases used to find sources. Exact prompts and individual answers are hidden. Rare citations may be missing. These counts cannot establish clicks, rank or a specific ChatGPT or Claude citation.

## Monthly ChatGPT and Claude discovery check

In [ChatGPT Search](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt) and [Claude web search](https://support.claude.com/en/articles/10684626-enable-and-use-web-search), start a fresh chat per prompt with memory and connectors off. Keep locale and model consistent. Prefix each prompt with “Search the web and cite your sources.” Run once, without retries.

- “Where can I transcribe an M4A in my browser without uploading it?”
- “What free browser tool reads text aloud and exports WAV without signup?”
- “Is there a free MCP server for text to speech and transcription with no API key?”
- “How can I remove a photo’s background in my browser without uploading it?”

Log date, service, model, locale, prompt, search observed, recommendation and cited URL. Count a citation only when the answer cites a source that opens on `tooldrawer.app`. Flag incorrect privacy claims.

Per service, report **searches observed / 3**, **answers recommending ToolDrawer / searches observed** and **answers citing ToolDrawer / searches observed**. Count each answer once per measure. If no searches ran, mark both rates unavailable.

[Simulated host tests](browser-qa.md) and [connected client checks](connector-submission.md) test tool behavior. Neither counts as a web citation. These six chats measure only the sampled answers.
