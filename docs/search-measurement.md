# Can people find ToolDrawer without knowing its name?

## Launch day

1. Confirm ownership of `tooldrawer.app` in Google Search Console and Bing Webmaster Tools. Check that both can read the [sitemap](https://tooldrawer.app/sitemap.xml).
2. Inspect `/`, `/voice`, `/transcribe` and `/redact` in [Google](https://support.google.com/webmasters/answer/9012289) and [Bing](https://www.bing.com/webmasters/help/url-inspection-55a30305). Record **indexed URLs out of four** per engine. A successful live fetch only proves access. For missing pages, check crawl errors, canonical URLs and indexing directives.
3. Check [robots.txt](https://tooldrawer.app/robots.txt) and CDN rules for Googlebot, Bingbot, [OAI-SearchBot](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt) and [Claude-SearchBot](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler). Crawl access alone says nothing about recommendations.

## After a week, then monthly

Recheck missing URLs. In [Google Performance](https://support.google.com/webmasters/answer/10268906) (Web) and [Bing Search Performance](https://www.bing.com/webmasters/help/search-performance-c680da36) (Web and Chat), review queries and landing pages separately per engine. Compare the latest 28 complete days with the prior 28 once both windows exist. Mark unavailable data as pending.

- **Impressions** count reported appearances of site links. **Clicks** count clicks through to the site. **CTR** is clicks divided by impressions, undefined at zero impressions. These counts cannot establish unique visitors or completed tasks.
- Separate queries containing “ToolDrawer”, “Tool Drawer” or the domain from other reported queries. For a recurring nonbrand query with impressions but few clicks, check whether the page title and snippet answer the request.

## Monthly chat check

In [ChatGPT Search](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt) and [Claude web search](https://support.claude.com/en/articles/10684626-enable-and-use-web-search), start a fresh chat per prompt with memory and connectors off. Keep locale and model consistent. Prefix each prompt with “Search the web and cite your sources.” Run once, without retries.

- “Where can I transcribe an M4A in my browser without uploading it?”
- “What free browser tool reads text aloud and exports WAV without signup?”
- “How can I permanently mask text in a PDF locally in my browser?”

Record date, service, model, locale, prompt, search observed, recommendation and cited URL. Open the citation to verify its destination. Per service, count **answers recommending ToolDrawer** and **answers citing tooldrawer.app** separately, each over answers that actually searched. Flag skipped searches and incorrect privacy claims. These samples show what those chats returned. They cannot establish rankings, audience reach or referral traffic.
