# Release order

The owner's steps for the next release, in the order they must run. Each step needs Justin's go-ahead. Written December 21, 2026, when npm and the MCP Registry had 0.6.0 and the site ran `d0c37bb8`.

**Why this order.** The site tells people to install from npm, so npm goes first. The registry checks both npm and the live site, so it goes after them. Search engines should see the finished `/install` page, so they go last. The registry sends people to 0.6.0 today, which replaces existing files, even the input file, so don't leave long gaps between the steps.

## 1. Publish the npm package

npm's 0.6.0 and this checkout's 0.6.0 have different files, so the version has to rise. Five commands leave, so use a minor bump. The steps below use 0.7.0.

1. On a clean `dev`, set 0.7.0 in the root `package.json` and `package-lock.json`, `server.json` (twice) `plugin/plugin.json`, and `packages/tooldrawer/package.json` and its lockfile. Run `npm run build:ui`, then `UPDATE_MCP_SNAPSHOT=1 node --test tests/mcp-snapshot.test.mjs`, because every MCP reply carries the version. Commit and push. From here until npm has 0.7.0, `npm run release` refuses to run.
2. Check the package:

   ```sh
   npm ci --prefix packages/tooldrawer
   npm run check
   node scripts/verify-local-package.mjs --release
   npm run score:candidate
   ```

   The last one runs the checks a site release needs, parity and one browser run per tool among them. A failure here is cheaper before the publish than after.

3. Publish from that commit:

   ```sh
   cd packages/tooldrawer
   npm login
   npm publish --access public
   ```

4. Confirm that npm has the same files. No output means they match:

   ```sh
   npm view tooldrawer version
   node --input-type=module -e 'import { requireSamePackage } from "./scripts/release.mjs"; requireSamePackage()'
   ```

   Run the second line from the repository root.

### After the npm publish, put the install command on /install

This is optional. The page works without it, and you can do it in a later site release. Change only the files named here. Anything under `packages/tooldrawer`, or a file copied into it by `scripts/sync-cli-shared.mjs`, is part of the published version, and changing it stops the site release.

1. Try it with an empty HOME: `HOME=$(mktemp -d) npx -y tooldrawer@latest install claude-code --yes`.
2. In `public/install.html`, replace the two lines for Claude Code, Codex and Gemini CLI with `npx -y tooldrawer@latest install <client>`. Do the same for Claude Desktop, which then needs no config file. Keep the Cursor and VS Code buttons. Windsurf, OpenClaw and other clients keep their steps.
3. In `src/setup-prompt.js`, make step 2 of `SETUP_PROMPT` run `npx -y tooldrawer@latest install <client> --yes` for those clients, and keep the manual step for the rest. Measure the first download again and update `FIRST_DOWNLOAD`. In `src/worker/install-md.js`, `localClient` writes the per-client blocks of `/install.md`: return the same install command there for the same clients. Update `COMMANDS` and the prefetch checks in `tests/install-page.test.mjs` to match.
4. Remove the 0.6.0 warnings from `llms-install.md` and [the CLI reference](../agent-cli.md), and the README's line about commands outside the five website tools.
5. Run `node scripts/verify-client-configs.mjs`, set `CLIENTS_RUN` in `src/setup-prompt.js` to that date, then run `node scripts/render-install-links.mjs` and `npm run check`.

## 2. Release the site

From a clean, pushed `dev` that contains `origin/main`. Scores belong to one commit, so make them again if anything changed since step 1:

```sh
npm run score:candidate
npm run release
```

It prints the exact `npm run release -- --publish <sha>` command. Run that. The release stops if npm and `packages/tooldrawer` have the same version but different files. `--allow-package-drift "<reason>"` is the one way past that, and the reason is saved in the release tag.

Check `https://tooldrawer.app/install`, `https://tooldrawer.app/install.md` and `https://tooldrawer.app/health`.

## 3. Publish the MCP Registry entry

In `r3dbars/tooldrawer-dev`, run [Publish ToolDrawer to the MCP Registry](https://github.com/r3dbars/tooldrawer-dev/actions/workflows/publish-mcp.yml) on `main`. It refuses to run unless the live site, `server.json` and npm agree. Then check:

```sh
curl -s "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.r3dbars%2Ftooldrawer/versions/latest" | grep -o '"version":"[^"]*"' | head -1
```

## 4. Let simple scripts read the agent files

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

## 5. Search consoles

1. [Google Search Console](https://search.google.com/search-console) → Add property → Domain → `tooldrawer.app`. Add the TXT record it shows in Cloudflare DNS, then verify.
2. Sitemaps → submit `https://tooldrawer.app/sitemap.xml`.
3. URL inspection → Request indexing, in this order. Google limits requests per day, so finish the list the next day if it stops you:
   - `/`
   - `/install`
   - `/voice`, `/transcribe`, `/clean-audio`, `/cutout`, `/upscale`
   - `/free-text-to-speech`, `/ai-voiceover`, `/free-transcription`, `/remove-background`, `/remove-background-noise`, `/upscale-small-image`
4. [Bing Webmaster Tools](https://www.bing.com/webmasters) → Import from Google Search Console. Submit the same sitemap.
5. After a week, follow [search measurement](../search-measurement.md#after-a-week-then-monthly).

## 6. Update the public mirror

Follow [the mirror steps](../distribution.md#github). Until this runs, the mirror's CLI reference says no command replaces an existing file, which is false for 0.6.0. The mirror copies `main`, so the corrected text gets there only after a site release. If the npm publish has to wait, release the site with `--allow-package-drift "<reason>"` first.
