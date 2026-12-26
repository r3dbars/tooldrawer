# Release order

Follow the [combined release checklist](../distribution.md#order-for-a-combined-release) for publication. It covers the approved source, public mirror, npm rehearsal and publication, site deployment and MCP Registry verification. Use each repository’s own commit ID. The site checks that the advertised package is already installable.

## Separate directory follow-up

These owner tasks came from the December 21, 2026 listing review. Check the current result before making changes. Website publication does not require any of these settings.

### Let simple scripts read the agent files

Cloudflare's Browser Integrity Check answers Python's standard library with `403 error code: 1010` on `llms.txt`, `tools.json`, `robots.txt` and the MCP server. Turn it off for those paths only. This step doesn't depend on a release.

1. Cloudflare dashboard → `tooldrawer.app` → Rules → Create rule → Configuration Rule.
2. Name: `Agent files without Browser Integrity Check`.
3. Choose Custom filter expression → Edit expression, and paste:

   ```text
   (http.host eq "tooldrawer.app" and (http.request.uri.path in {"/llms.txt" "/llms-full.txt" "/tools.json" "/robots.txt" "/sitemap.xml" "/mcp"} or starts_with(http.request.uri.path, "/mcp/") or starts_with(http.request.uri.path, "/.well-known/") or ends_with(http.request.uri.path, ".md")))
   ```

4. Add the setting **Browser Integrity Check** and set it to **Off**. Deploy.
5. Check. Every line should say 200:

   ```sh
   python3 -I -c 'import urllib.request as u
   for p in ("/llms.txt", "/tools.json", "/robots.txt", "/sitemap.xml", "/mcp/server-card", "/voice.md"):
       print(u.urlopen(u.Request("https://tooldrawer.app" + p, headers={"X-ToolDrawer-Probe": "audit"})).status, p)'
   ```

The telemetry collector and the pages keep the check.

### Search consoles

1. [Google Search Console](https://search.google.com/search-console) → Add property → Domain → `tooldrawer.app`. Add the TXT record it shows in Cloudflare DNS, then verify.
2. Sitemaps → submit `https://tooldrawer.app/sitemap.xml`.
3. URL inspection → Request indexing, in this order. Google limits requests per day, so finish the list the next day if it stops you:
   - `/`
   - `/install`
   - `/voice`, `/transcribe`, `/clean-audio`, `/cutout`, `/upscale`, `/edit-video`, `/add-captions`, `/reframe-video`, `/find-moments`, `/identify-speakers`, `/remove-music`
   - `/free-text-to-speech`, `/ai-voiceover`, `/free-transcription`, `/remove-background`, `/remove-background-noise`, `/upscale-small-image`
4. [Bing Webmaster Tools](https://www.bing.com/webmasters) → Import from Google Search Console. Submit the same sitemap.
5. After a week, follow [search measurement](../search-measurement.md#after-a-week-then-monthly).
