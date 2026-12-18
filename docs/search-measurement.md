# Can people find ToolDrawer without knowing its name?

## Check tool selection locally

`node tests/discovery-bench.mjs --set <set>` scores `find_tool`'s search on one fixture set. Add `--verbose` to list the misses. Each set holds ten unbranded English requests per live tool in `tests/<set>/<tool id>.json`. A set may also hold `unsupported.json`: requests no tool can do. One of those passes only when search lists no ready tool and gives an `unsupported` label, so the agent can say so instead of offering a loosely related tool. **Top-1** counts requests where the intended tool ranks first, **top-3** where it is anywhere in the first three. An unsupported request counts the same for both.

| Set | What it is | Use |
| --- | --- | --- |
| `queries` | The first ten requests per tool, mostly short. | Training |
| `holdout` | Held back for the first evaluation, then reviewed during tuning. | Training |
| `adversarial-dev` | Agent-style `find_tool` queries plus 70 unsupported requests. Same recipe as `adversarial`, from a separate run. | Training |
| `holdout-v2` | Plain requests from people, written fresh in December 2026. | Sealed at first, see below |
| `adversarial` | Agent-style queries: terse keyword strings, long task sentences with file paths, near-miss words, constraints such as offline or free, several wants in one request, typos and trade jargon. Plus 70 unsupported requests: near-miss file jobs and jobs outside the drawer. | Sealed at first, see below |

`npm run check` runs every set with `--check` and the per-set minimums in `DISCOVERY_SETS` in the bench, and `--scores` writes score records (`discovery` check; `top1_rate`, `top3_rate` with a set prefix such as `adversarial_`, and `<prefix>unsupported_rate`). `npm run score -- compare <base> <head>` compares them.

### How the sets were written

A separate `claude -p` process wrote each new set from the public MCP description of every tool and a short brief, without the ranker or the older fixtures in view. Every label was reviewed by hand against the tool descriptions. Exact duplicates across sets were rewritten in the training copy. The sets were committed, with their baseline scores in the commit message, before any ranker change.

### The rule for honest numbers

A set you tune on becomes a training set. Report numbers from sets that were scored only after the last ranker change, and say which sets were seen during tuning. To measure again after more tuning, write a new set the same way (`tests/<name>/`, a new entry in `DISCOVERY_SETS`, and the set names in `scripts/check-fast.mjs`, `scripts/check.mjs` and `scripts/new-tool/plan.mjs`) and commit it before changing the ranker.

RESULTS_PLACEHOLDER

### How find_tool ranks

`find_tool` calls `searchTools` in [src/worker/find-tool-search.js](../src/worker/find-tool-search.js). It adds the job vocabulary in [src/tools/search-terms.js](../src/tools/search-terms.js) and a word model to the catalog ranker in [src/worker/catalog.js](../src/worker/catalog.js):

1. Misspelled key terms are read as meant ("transcibe", "backgroud"), except real words one letter away.
2. Jobs no tool can finish get an `unsupported` label: the rules in [search-boundary.js](../src/tools/search-boundary.js) and, for `find_tool` only, [search-boundary-more.js](../src/tools/search-boundary-more.js).
3. Each tool scores the words that point to its job: the input named, the result wanted, actions and trade words. A more specific tool's signal lowers its general sibling ("Spanish SRT to English" goes to Translate Subtitles, not Caption).
4. A request of two or more words where no tool shows evidence of its job, only shared words such as "photo" or "pdf", gets `unsupported: "no-tool"`.
5. A word model gives a second opinion: naive Bayes over the request's words and word pairs, counted from the training sets by `scripts/build-search-model.mjs` into `src/tools/search-model.generated.js`. It replaces the ranker's first choice only when it rates its own pick clearly higher than the ranker's, by a margin that grows for short requests and for ranker picks far ahead of their runner-up. It can also turn a weak match into `no-tool`, or a `no-tool` into a tool, but never overrules a named unsupported rule. After changing a training set or adding a tool, run `node scripts/build-search-model.mjs`; `npm run check` fails while the model is stale.

The word model learns from the same kind of synthetic requests the sets hold, so it measures well on them. Real agent traffic may phrase things differently; the [monthly checks below](#monthly-chatgpt-and-claude-discovery-check) and `find_tool` telemetry are the outside view.

The website search box and in-app suggestions use the lighter rankers in [rank.client.js](../src/ui/atelier/rank.client.js) and `catalog.js` without the job vocabulary or the word model, to keep the browser bundles and the self-contained chat panel within their size budgets. They share the rules in `search-boundary.js`.

The [250-query discovery audit](search-audit.md) records a separate test of longer requests, including quote checks, silence removal and clipping. It includes the original results and a browser recheck after the catalog expanded.

## Launch day

1. Confirm ownership of `tooldrawer.app` in Google Search Console and Bing Webmaster Tools. Check that both can read the [sitemap](https://tooldrawer.app/sitemap.xml).
2. Inspect `/`, `/voice`, `/transcribe` and `/redact` in [Google](https://support.google.com/webmasters/answer/9012289) and [Bing](https://www.bing.com/webmasters/help/url-inspection-55a30305). Record **indexed URLs out of four** per engine. A successful live fetch only proves access. For missing pages, check crawl errors, canonical URLs and indexing directives.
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
- “How can I permanently mask text in a PDF locally in my browser?”

Log date, service, model, locale, prompt, search observed, recommendation and cited URL. Count a citation only when the answer cites a source that opens on `tooldrawer.app`. Flag incorrect privacy claims.

Per service, report **searches observed / 3**, **answers recommending ToolDrawer / searches observed** and **answers citing ToolDrawer / searches observed**. Count each answer once per measure. If no searches ran, mark both rates unavailable.

[Simulated host tests](browser-qa.md) and [connected client checks](connector-submission.md) test tool behavior. Neither counts as a web citation. These six chats measure only the sampled answers.
