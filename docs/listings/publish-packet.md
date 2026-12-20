# Publish packet

Everything below is an outward step for the owner. Each section has the order to do it in, the exact copy, the form or pull request, what must be true first, and what to check afterwards. The December 20 update below supersedes the historical checklist. Recheck each listing before submitting to avoid duplicate requests.

The six lead tools are the ones on the homepage (`websiteApps` in [src/website.js](../../src/website.js)): Text to Speech, Speech to Text, Background Remover, Audio Enhancer, Image Upscaler and YouTube Transcript. Use all six for the website. Hosted listings omit YouTube Transcript. For the focused Claude endpoint use only the tools in its submission packet.

## December 20 verification

The public release at `7ada515f` served six task pages and all 22 checked listing assets. The seventh page for small images is in development. The server card and npm package are at 0.6.0. See [the distribution audit](../organic-distribution.md).

**MCPServers.org accepted the free submission for review on December 20.** The confirmation said to allow two weeks for review and expect an email if approved. Do not resubmit. Check listing status on January 3, 2027. A submitted listing is not a published listing.

**MCP.Directory confirmed receipt on December 20.** Its estimate was 24 hours. Check the live listing after review before advertising availability.

## Historical distribution hold, December 19

Production still reports `2340fba`. All six search pages and the voiceover MP4 returned 404. Keep the release, uploads, submissions and public pull requests on hold. The previous release approval does not cover a changed commit.

The read-only audit of `fb3d266d` found clean records for three of 23 required checks. Local package verification and all 19 model benchmarks, including Split Any Song and 3D Photo Pop, were missing. The earlier 17-task run belongs to another commit. Presence of a record alone does not establish a pass.

For any future approved release, use a clean independent clone on the branch named `dev` matching `origin/dev`. A detached checkout fails the guard. Recalculate the required checks for the approved commit, verify their results and stop if the commit changes. Keep the shared checkout untouched.

## Status

| Channel | Live | Drafted | Blocked on |
| --- | --- | --- | --- |
| Official MCP Registry | `io.github.r3dbars/tooldrawer` 0.5.2 is latest. `curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=tooldrawer"` returns 0.4.2, 0.5.0 and 0.5.2 | 0.6.0 is live on the site's server card and on npm, so the registry is one version behind | The publish workflow (owner); nothing else blocks it |
| npm `tooldrawer` | 0.6.0 is latest, `mcpName` set | README install badges on dev | Next package release for the README to change on npm |
| Website | `/health` reports 0.6.0 from `2340fba` (tag `live-20261218-2340fba`); 50 URLs in the sitemap; `/docs#listings` links Glama. `/free-text-to-speech` and `/listing/voice.png` return 404 until the next release | Seven planned search pages (Text to Speech twice, Speech to Text, Background Remover, Audio Enhancer, Image Upscaler for small images only, YouTube Transcript), "Listed on" line, screenshots and demo | Release (owner) |
| Search engines | robots.txt allows search and AI crawlers; sitemap serves. A web search for "tooldrawer.app" and for the target phrases returned no tooldrawer.app result | [Search measurement](../search-measurement.md) launch-day steps | Search Console and Bing Webmaster verification (owner) |
| `llms.txt`, server card, agent skill | `/llms.txt`, `/llms-full.txt`, `/mcp/server-card`, `/.well-known/agent-skills/index.json` all return 200 | Six-tool lead, three ways in and a job-to-call table on dev. Further agent discovery work belongs to the goal 4 thread | Release |
| Glama | Connector page and server page both return 200. Unclaimed. `/.well-known/glama.json` returns 404 | Claim route in the Worker; `glama.json` in the mirror | Claim (owner), secret and release |
| awesome-mcp-servers | [Pull request 23676](https://github.com/punkpeye/awesome-mcp-servers/pull/23676) open, automated check passed, no review | — | Glama score on the server page (claim) |
| awesome-remote-mcp-servers | Not listed, no pull request | Entry below | A star from the opening account, then the pull request (owner). The site link it requires is live at `/docs#listings` |
| Docker MCP Catalog | Not listed, no pull request | Entry on the fork branch [r3dbars/mcp-registry `add-tooldrawer`](https://github.com/r3dbars/mcp-registry/tree/add-tooldrawer), passes the catalog validator (December 18) | Docker Desktop test and pull request (owner) |
| Claude directory | Nothing submitted. The December 18 production audit found 18 calls on `/mcp/claude` | Data handling notes, 20 test cases covering 16 calls, five screenshots and portal answers in the [submission packet](../connector-submission.md#submission-packet) | Wait for the revised catalog to go live before the owner's custom-connector test and submission |
| ChatGPT directory | Nothing submitted | Packages, tool audit and reviewer notes in [connector submission](../connector-submission.md#chatgpt) | Release with YouTube Transcript off `/mcp` (decided 2026-12-18), demo video, domain challenge, portal submission (owner). Packet: [review packet](../connector-submission.md#review-packet) |
| Cursor, VS Code | No gallery entry. Install links work | README badges on dev | npm and mirror README updates |
| LM Studio, Goose | Site has the LM Studio link | Deeplinks in [install links](install-links.md) | Nothing; optional docs placement |
| Cline marketplace | Not listed | Reason drafted | A Cline install test (owner), then the issue |
| mcpservers.org | Submitted December 20 | Free, remote, no authentication | Await directory review |
| mcp.so | Not listed | Copy ready | Paid only ($69 or $99) |
| PulseMCP | Not found by automated check (403) | — | Mirrors the registry; check by hand |
| Smithery | `smithery.ai/server/tooldrawer` returns 404 | — | Publishing docs return "Not found"; hold |
| GitHub public mirror | `r3dbars/tooldrawer` public, 0 stars, 16 topics, homepage set | Social preview image on dev | Mirror update after release (owner) |

## Ranked plan

Ranked by expected people or agents reached per hour of the owner's time. Do them in this order.

1. **Release dev** (15 minutes). The search pages, listing media, demo, `llms.txt` lead and channel labels are only on dev. The release adds two default-on diagnostics labels, `ref_cat` and `via`, and needs your approval for them. `npm run release` on a clean, pushed dev, then the exact publish command it prints.
2. **Verify the site in Google Search Console and Bing Webmaster Tools, submit the sitemap, and request indexing for the search pages** (20 minutes). Nothing on tooldrawer.app shows up in search today. The search pages answer "free text to speech no signup" style queries with a working tool. Bing also feeds the AI answer engines that cite sources.
3. **Claim Glama, both pages** (15 minutes plus the secret in the release). Unblocks the awesome-mcp-servers review and the awesome-remote-mcp-servers rule, and gives a score badge.
4. **awesome-remote-mcp-servers pull request** (10 minutes). Wait for the release so reviewers can see the search pages.
5. **Show HN and one subreddit post with the voiceover demo** (60 minutes including replies). The biggest single spike available, and it lands on pages that now convert. Wait until all six cards on the quality board are rated Great.
6. **Claude directory, focused endpoint** (2 to 3 hours, one time). After the catalog update goes live, run all 20 cases while signed in, then complete the portal form. The third-party question is decided (disclose), and the screenshots are made.
7. **Docker MCP Catalog pull request** (30 minutes with Docker Desktop). Refresh the fork and validate its revised tool list before testing.
8. **Publish 0.6.0 metadata to the MCP Registry** (5 minutes, ready now: the live server card already says 0.6.0). Feeds Glama, PulseMCP and the VS Code gallery with current metadata.
9. **Update the public mirror** (15 minutes, after the release). Puts the badges, screenshots and `glama.json` on GitHub.
10. **mcpservers.org** submitted December 20. Await review.
11. **Cline marketplace issue** (30 minutes including the Cline test).
12. **ChatGPT directory** (4+ hours). High reach. YouTube Transcript is off `/mcp` as of the next release; it still needs a recorded review video.
13. **GitHub social preview** (2 minutes). Small, do it with the mirror update.
14. Optional, by hand when there is slack: LobeHub, MCP Market, cursor.directory. Skip mcp.so unless paying is worth it. Hold Smithery.

## Measurement links

Use these on every listing so each channel shows up in basic diagnostics as a fixed `via` label. The `via` value is read once and removed from the address bar; canonical URLs never carry it. See [telemetry](../telemetry.md) for the field.

| Channel | Website link |
| --- | --- |
| Glama | `https://tooldrawer.app/?via=glama` |
| Official registry `websiteUrl` | keep `https://tooldrawer.app` (the registry checks it) |
| awesome-remote-mcp-servers | `https://tooldrawer.app/?via=awesome_remote` |
| awesome-mcp-servers | `https://tooldrawer.app/?via=awesome_mcp` |
| Docker catalog | `https://tooldrawer.app/?via=docker` |
| Cline | `https://tooldrawer.app/?via=cline` |
| mcpservers.org | `https://tooldrawer.app/?via=mcpservers` |
| npm README | `https://tooldrawer.app/?via=npm` |
| GitHub README | `https://tooldrawer.app/?via=github` |
| Show HN | `https://tooldrawer.app/free-text-to-speech?via=hn` |
| Reddit | `https://tooldrawer.app/free-text-to-speech?via=reddit` |

Every label above is in the `via` allowlist in `src/telemetry/vocab.js`; a label must be released before a listing links with it. Run `npm run report:channels` a week after each step. MCP and CLI installs carry no listing label, because every listing installs the same URL and command; read them by client in the same report. [Distribution](../distribution.md#channel-measurement) has the full list.

## Media for listings

After the release, everything below is served from `https://tooldrawer.app/listing/`. The files are in `public/listing/`; [listings](README.md) says how to regenerate them.

| Tool | Screenshot, 1280 × 800 | Square, 800 × 800 |
| --- | --- | --- |
| Text to Speech | `voice.png` | `voice-square.webp` |
| Speech to Text | `transcribe.png` | `transcribe-square.webp` |
| Background Remover | `cutout.png` | `cutout-square.webp` |
| Audio Enhancer | `clean-audio.png` | `clean-audio-square.webp` |
| Image Upscaler | `upscale.png` | `upscale-square.webp` |
| YouTube Transcript | `youtube.png` | `youtube-square.webp` |

- **Demo** · `voiceover-demo.mp4` (31 seconds, with sound), `voiceover-demo.webm`, poster `voiceover-demo-poster.webp`. A fictional bakery script goes from text to a saved WAV.
- **Icon** · `icon-400.png` for forms that want 400 × 400; `plugin/assets/tooldrawer.png` for 512 × 512.
- **Banner** · `docs/listings/social-preview.png`, 1280 × 640.
- The Claude directory wants its own screenshots from the focused build; see [connector submission](../connector-submission.md#submission-packet).

## Shared copy, six-tool lead

**Short** (99 characters) · Free text to speech, transcription, background removal, audio cleanup and upscaling on your device.

**Hosted listing** · Free voiceovers, transcripts, background removal, audio cleanup and upscaling. Files stay on your device. No account required.

**Website and CLI**

> ToolDrawer includes six free tools that run on your device: Text to Speech, Speech to Text, Background Remover, Audio Enhancer, Image Upscaler and YouTube Transcript. Turn a script into a WAV voiceover, transcribe a recording, cut a product out of a photo, take background noise out of speech, enlarge a small image, or pull a video's captions as text.
>
> Files you choose are processed on your device. Models download once on first use. No account, API key or subscription.
>
> Use the website at `https://tooldrawer.app` or run `npx -y tooldrawer` locally. The hosted chat tools at `https://tooldrawer.app/mcp` omit YouTube Transcript.

The registry description in `server.json` stays as it is until the next release changes it; it is checked against the live server card.

## 1. Release dev

Prerequisites: dev is clean and pushed, contains `origin/main`, and `npm run check` passes. npm already has `tooldrawer@0.6.0`, which the release script requires.

1. In the independent clone on the approved dev commit: `npm run release`. It runs the model verification and the full check, then prints the publish command.
2. Run that exact command.
3. Run `npm run test:live -- https://tooldrawer.app`. Check: `curl -s https://tooldrawer.app/health` reports the new release and version 0.6.0; each new search page returns 200; `/install` shows the "Listed on" line; `npm run verify:connectors -- --status`.

## 2. Search Console and Bing Webmaster Tools

1. Google Search Console → Add property → Domain `tooldrawer.app` → add the TXT record in Cloudflare DNS.
2. Sitemaps → submit `https://tooldrawer.app/sitemap.xml`.
3. URL inspection → Request indexing for the seven search pages first (`/free-text-to-speech`, `/ai-voiceover`, `/free-transcription`, `/remove-background`, `/remove-background-noise`, `/upscale-small-image`, `/youtube-transcript`), then `/`, `/voice`, `/transcribe`, `/cutout`, `/clean-audio`, `/upscale` and `/youtube`.
4. Bing Webmaster Tools → Import from Search Console (fastest) → submit the same sitemap.
5. Check after a week, as [search measurement](../search-measurement.md) describes: indexed URLs out of the list above per engine.

## 3. Glama

Two pages, one sign-in with GitHub as `r3dbars`.

- **Server page** [glama.ai/mcp/servers/r3dbars/tooldrawer](https://glama.ai/mcp/servers/r3dbars/tooldrawer): the mirror already carries `glama.json` with maintainer `r3dbars`. Claim it, then check its score badge renders. Reply on pull request 23676 once the score shows.
- **Connector page** [glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer): steps in [listings](README.md#glama). The claim JSON goes in the Worker secret `GLAMA_CONNECTOR_CLAIM` through the release; never in Git.
- Check: `curl -s https://tooldrawer.app/.well-known/glama.json` matches what Glama shows, and both pages say claimed.

## 4. awesome-remote-mcp-servers

Prerequisites: the `/docs#listings` Glama link (live since `2340fba`), the Glama connector badge rendering, and a star on `punkpeye/awesome-remote-mcp-servers` from the account that opens the pull request.

Entry, alphabetical under **Multimedia**:

```markdown
- [ToolDrawer](https://tooldrawer.app/?via=awesome_remote) `https://tooldrawer.app/mcp`
  [![ToolDrawer MCP connector](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer)
  🔓 - Free voiceovers, transcripts, background removal, cleaner audio and upscaling that run on your device.
```

Title · Add ToolDrawer to Multimedia

Body:

> Adds ToolDrawer, a no-auth Streamable HTTP server at `https://tooldrawer.app/mcp`. It opens small tools for text to speech, transcription, background removal, audio cleanup and image upscaling. Files chosen in a tool are processed on the user's device.
>
> Glama connector: https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer
> Page on our site linking to it: https://tooldrawer.app/docs#listings

Check: the list's automated checks pass; answer review.

## 5. Show HN and Reddit

**Waiting on the six cards.** Hold both posts until all six tools are rated Great on the quality board.

Complete steps 1 to 3, verify the public demo and set aside two hours to answer comments.

**Show HN** · Title: `Show HN: ToolDrawer – free text to speech, transcription and cutouts that run on your device`

URL: `https://tooldrawer.app/free-text-to-speech?via=hn`

First comment:

> I wanted the jobs people pay monthly subscriptions for (voiceovers, transcripts, background removal) to be free and private, so ToolDrawer runs open-weight models in the browser. The voice is a compact Kokoro-82M and transcription is Moonshine; nothing you choose is uploaded. The same tools work inside Claude and ChatGPT as an MCP server (`https://tooldrawer.app/mcp`) and in a terminal (`npx -y tooldrawer speak "Hello" -o hello.wav`). No account. I'd love to hear where it breaks on your device.

Check this wording against the release before posting; model sizes change.

**Reddit** · One post in a subreddit whose rules allow tool posts, with the demo video and the same facts. Read the subreddit's self-promotion rule first.

Check: `npm run report:channels` for `via=hn` and `via=reddit` after 24 hours and after a week.

## 6. Claude directory

**Status: packet ready, waiting on the owner's connector test and submission.**

Follow the [submission packet](../connector-submission.md#submission-packet) top to bottom in one sitting. Submit only `https://tooldrawer.app/mcp/claude`. Confirm that it lists 16 calls. Fourteen open the 16 apps, with two modes each for `compare` and `cluster`. The other two calls are `find_tool` and `open_tool`. Of the six lead tools it carries only Speech to Text: the policy excludes generated audio and image editing, and YouTube Transcript reads a third-party service. So the Claude listing leads with Speech to Text and the document tools. Ask Anthropic before adding Audio Enhancer.

Decided December 18, 2026: disclose the jsDelivr libraries and the four Hugging Face models in the portal's data handling notes, and self-host them later. The packet holds those notes, the 20 custom-connector cases and additional negative checks, and every portal answer. Make the screenshot zip with the two commands in its step 2. `dist/` is not committed, so rebuild it in the checkout you submit from.

## 7. Docker MCP Catalog

Prepared December 18, 2026: the entry is committed on the fork branch [r3dbars/mcp-registry `add-tooldrawer`](https://github.com/r3dbars/mcp-registry/tree/add-tooldrawer) (commit `6bbb032`). The catalog validator passed every check on that branch, and `find_tool` answered a direct call against `https://tooldrawer.app/mcp`. The description and tags lead with the six tools. Not tested: the Docker Desktop import, gateway and client call.

The revised entry passed local validation on December 19. It removes YouTube Transcript from the description and tags. The fork still has the earlier copy. After approval, sync the fork and repeat validation there before testing.

1. Run the Docker Desktop test in [listings → Docker Desktop test](README.md#docker-desktop-test): `task validate`, `task catalog`, `docker mcp catalog import`, `docker mcp server enable tooldrawer`, `docker mcp gateway run`, call `find_tool` from a connected client, then `docker mcp catalog reset`.
2. Open the pull request from the [compare page](https://github.com/docker/mcp-registry/compare/main...r3dbars:mcp-registry:add-tooldrawer?expand=1). Title: `Add ToolDrawer (remote)`. Body: [pull request text](README.md#pull-request-text).

Check: the pull request's automated checks pass; answer Docker's review.

## 8. MCP Registry 0.6.0

Ready now, because the live server card says 0.6.0: Actions → **Publish ToolDrawer to the MCP Registry** → Run workflow on `main` in `r3dbars/tooldrawer-dev`. Check: the registry search returns 0.6.0 as latest.

## 9. Public mirror

Steps in [distribution](../distribution.md#github), only after the release. Then upload `docs/listings/social-preview.png` (1280 × 640) under Settings → General → Social preview.

## 10. mcpservers.org

[Form](https://mcpservers.org/submit): name ToolDrawer, category Other, description the 99-character short copy, website `https://tooldrawer.app/?via=mcpservers`, registry name `io.github.r3dbars/tooldrawer`, remote supported, contact hello@tooldrawer.app. Free review.

## 11. Cline marketplace

Prerequisite: install `npx -y tooldrawer mcp` in Cline using only `llms-install.md`, then list the tools. File the issue on `cline/mcp-marketplace` with the repository URL `https://github.com/r3dbars/tooldrawer`, a 400 × 400 PNG and the reason in [listings](README.md#cline-marketplace).

## 12. ChatGPT directory

Follow [connector submission → ChatGPT](../connector-submission.md#chatgpt). YouTube Transcript is off the reviewed `/mcp` endpoint (decided 2026-12-18); it stays on the website and the CLI. That change is live only after the next approved release. Then follow the [review packet](../connector-submission.md#review-packet).

## After each step

Install or open the listing from a signed-out browser or an unrelated account, run one sample, and record the public URL, the release and the date in the status table above and in [distribution](../distribution.md#additional-directories).
