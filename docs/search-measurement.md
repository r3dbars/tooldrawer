# Can people find ToolDrawer without knowing its name?

## Check tool selection locally

Run `node tests/discovery-bench.mjs --verbose` and repeat with `--holdout`. These commands exercise the same search function as `find_tool`. Each set contains ten synthetic, unbranded English requests per live tool. The first score counts requests where the intended tool ranks first. The second counts requests where it appears anywhere in the first three results.

Both sets are now regression fixtures. The second was held back for the first evaluation, then reviewed during tuning. Use fresh requests to estimate performance on unseen language. The local `npm run check` requires at least 90% first-choice and 95% top-three matches per set. These thresholds measure catalog routing only. Use the separate checks below to measure external discovery.

The [250-query discovery audit](search-audit.md) records a separate test of longer requests, including quote checks, silence removal and clipping. It includes the original results and a browser recheck after the catalog expanded.

## Task pages

Task pages answer one common search with the working tool on the page: `/free-text-to-speech`, `/ai-voiceover`, `/free-transcription`, `/remove-background`, `/remove-background-noise` and `/youtube-transcript`. Each opens one of the six website tools under its own title, description, headline and self-canonical URL. The tool sits under the headline. Below it come short notes on how the tool runs on the device, what the person keeps and its limits, then questions with FAQPage JSON-LD. The sitemap, `llms.txt`, `/tools.json` (`taskPages`), `/tools` and the matching tool guides link to them.

- Paths and link text live in [`src/search-paths.js`](../src/search-paths.js), which the app reads to open the right tool. The copy lives in [`src/search-pages.js`](../src/search-pages.js). [`tests/search-pages.test.mjs`](../tests/search-pages.test.mjs) checks routes, canonicals, order, JSON-LD and cross-links.
- Add a page only for a website tool, and only when the page can do the job the search asks for. Image Upscaler has no page: it accepts images up to 0.6 MP, so most people searching for an upscaler would arrive with photos it refuses.
- Every claim must stay true of the tool: model sizes from the catalog and entry screens, formats from the guides, privacy from `/privacy`. Describe other products by behavior only. Answer only questions with real answers.
- In Search Console, inspect the task pages alongside the four launch URLs and record their queries separately.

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
