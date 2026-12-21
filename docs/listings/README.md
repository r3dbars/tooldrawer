# Listing drafts for MCP directories

Drafts for directories other than Claude and ChatGPT, checked December 18, 2026. The order and status are in [distribution](../distribution.md#additional-directories). MCPServers.org and MCP.Directory confirmed receipt on December 20. See the [publish packet](publish-packet.md) before taking further action. Submitting, opening a pull request elsewhere or creating an account needs the owner.

- [Install links](install-links.md) for Cursor, VS Code, LM Studio and Goose, plus README badges
- [Publish packet](publish-packet.md): status, ranked plan and the owner's steps for every channel
- [Docker MCP Catalog entry](docker-mcp-registry/servers/tooldrawer/), validated with the catalog's own validator and pushed to a fork branch; [test steps and pull request text](#docker-mcp-catalog)

## Shared copy

Use the name **ToolDrawer** and the links from [distribution](../distribution.md#listing-copy). Check a field's length with `node -e 'console.log(process.argv[1].length)' "<text>"`.

| Field | Text | Length |
| --- | --- | --- |
| Short, remote | On-device AI tools for transcripts, voiceovers, audio, photos, PDFs, OCR, redaction and CSVs. | 93 |
| Short, local stdio | Local media and document tools for coding agents: speech, transcripts, cutouts, OCR and redaction on your files. No API key. | 124 |
| One sentence, 120 max | Voiceovers, transcripts, cleaner audio, background removal and redaction that run on your device. | 97 |
| One-liner | Voiceovers, transcripts, cleaner audio, background removal and redaction that run on your device. Works in Claude, ChatGPT, your browser and the terminal. No account. | 166 |
| Long | The long description in [distribution](../distribution.md#listing-copy) | |

**Categories, best first** · Productivity · Multimedia or Audio · Image editing · Documents. Use Developer Tools only for listings of the local stdio package.

**Tags** · `text-to-speech`, `speech-to-text`, `transcription`, `background-removal`, `noise-reduction`, `ocr`, `redaction`, `local-ai`, `no-api-key`

**Icon** · `plugin/assets/tooldrawer.png` (512 × 512 PNG) or `https://tooldrawer.app/favicon.svg`. For forms that want 400 × 400, such as Cline's, use `https://tooldrawer.app/listing/icon-400.png`.

**Images** · A 1280 × 640 social card is at [social-preview.png](social-preview.png), for GitHub and any directory that wants a banner. Real panel screenshots of the six website tools, each showing a result from synthetic input: a fictional bakery script, a synthetic voice memo, the built-in drawer photo and street recording, and fictional captions. They are served from `https://tooldrawer.app/listing/` once a release includes them; until then use the files in `public/listing/`.

| Tool | 1280 × 800 PNG | Same as WebP | 800 × 800 close-up |
| --- | --- | --- | --- |
| Text to Speech | `voice.png` | `voice.webp` | `voice-square.webp` |
| Speech to Text | `transcribe.png` | `transcribe.webp` | `transcribe-square.webp` |
| Background Remover | `cutout.png` | `cutout.webp` | `cutout-square.webp` |
| Audio Enhancer | `clean-audio.png` | `clean-audio.webp` | `clean-audio-square.webp` |
| Image Upscaler | `upscale.png` | `upscale.webp` | `upscale-square.webp` |
| YouTube Transcript | `youtube.png` | `youtube.webp` | `youtube-square.webp` |

**Demo** · `voiceover-demo.mp4` (H.264 with sound, 1100 × 780, 31 seconds, 0.4 MB), `voiceover-demo.webm` and the poster `voiceover-demo-poster.webp`, in the same folder. It pastes a fictional bakery script into Text to Speech, picks the Nova voice, plays it with the words lit and saves the WAV.

Regenerate the screenshots with `QA_PORT=8962 node scripts/listing-media.mjs` against a local Worker, and the 400 × 400 icon with `node scripts/render-brand.mjs`. Claude's directory wants its own set from the focused build; see [the Claude listing](../connector-submission.md#submission-packet).

**Auth** · None. **Transport** · Streamable HTTP for the remote; stdio for `npx -y tooldrawer mcp`. **Pricing** · Free.

**Privacy note for any form that asks** · Files chosen in a ToolDrawer panel are processed on the device. The hosted endpoint receives tool arguments, such as text sent for narration. The local package downloads models once and never uploads files.

## Glama

Glama already lists the remote at [glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer), picked up from the official registry. On December 18 it reported healthy, 46 tools, and a tool definition quality grade of B (3.2 of 5). Its notes: overlapping tools such as `redact`, `private_copy` and `blur_faces`, and a high tool count.

**Overlapping tools.** Each description opens with its own purpose sentence (input, then result), names the sibling call to use where jobs overlap, and says where the work runs. [tests/mcp-tool-quality.test.mjs](../../tests/mcp-tool-quality.test.mjs) checks both endpoints. The pairs Glama named now read:

| Call | Job | Points to |
| --- | --- | --- |
| `redact` | Cover names, emails, phone numbers and other details with solid boxes in an image, PDF or text, then save a flattened copy | `private_copy` for aliases across files, `support_ticket`, `blur_faces` |
| `private_copy` | Swap names and contact details for consistent aliases across files, keep a local restore key, export the masked text | `redact` for solid boxes on an image or PDF |
| `blur_faces` | Blur every face in a set of photos, choose who stays visible, save flattened PNGs | `redact` for names or numbers |

**Current development catalog.** The full endpoint lists 40 calls for 45 hosted panels. Seven pairs share a call. For example, `compare` opens the document comparison by default and `mode: "estimates"` opens the estimate comparison. Older call names for the shared modes remain available as aliases. YouTube Transcript is available on the website and CLI only. Verify the deployed list before updating the listing.

- `https://tooldrawer.app/mcp/claude` is the focused edition: 16 document and transcription tools through 14 calls plus `find_tool` and `open_tool`, 16 calls in all.
- On `/mcp`, `find_tool` and `open_tool` reach every hosted panel, so a client can expose just those two.

Glama scores the listing again after its next crawl. Record the new grade here when it changes.

Claiming lets the owner manage the listing and see its health checks. Glama verifies a remote connector by the exact JSON it shows, served at `https://tooldrawer.app/.well-known/glama.json`, or by DNS. The Worker serves that path from the `GLAMA_CONNECTOR_CLAIM` secret and returns 404 while it is unset or not a JSON object.

Steps for the owner:

1. Sign in to Glama with the GitHub account `r3dbars`, open the listing and choose to claim it. Choose the HTTP file method and copy the JSON exactly.
2. Store it as the Worker secret `GLAMA_CONNECTOR_CLAIM` through the approved release process. It is a public token, but keep it out of Git.
3. Deploy the commit that contains the route, then check `curl -s https://tooldrawer.app/.well-known/glama.json` matches and finish the claim in Glama.
4. Keep the secret set. Glama starts a seven-day grace period if the file disappears.

The public repository could instead carry `glama.json` at its root. Add it in the development repository so the next mirror update includes it, or use the connector claim.

## awesome-remote-mcp-servers

Pull request to `punkpeye/awesome-remote-mcp-servers`. It requires a Glama connector badge, a reachable endpoint that answers `initialize`, a star on the repository from the account that opens the pull request, and **a link from tooldrawer.app to the Glama listing**. A README or the Glama page itself does not count. The link is under Registry and listings at `https://tooldrawer.app/docs#listings`, with a test in `tests/public-trust-pages.test.mjs`. The live page linked to the connector on December 20. The footer of `/install` also links Glama, the MCP Registry and npm.

Entry, alphabetical under **Multimedia**:

```markdown
- [ToolDrawer](https://tooldrawer.app) `https://tooldrawer.app/mcp`
  [![ToolDrawer MCP connector](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer)
  🔓 - Voiceovers, transcripts, cleaner audio, background removal and redaction that run on your device.
```

Pull request title · Add ToolDrawer to Multimedia

Pull request body:

> Adds ToolDrawer, a no-auth Streamable HTTP server at `https://tooldrawer.app/mcp`. It opens small tools for voiceovers, transcripts, audio cleanup, background removal and redaction. Files chosen in a tool are processed on the user's device.
>
> Glama connector: https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer
> Page on our site linking to it: https://tooldrawer.app/docs#listings

## Docker MCP Catalog

Remote entry in [docker-mcp-registry/servers/tooldrawer](docker-mcp-registry/servers/tooldrawer/): `server.yaml`, `tools.json` (`[]`, as the catalog requires for remote servers) and `readme.md`. The description and tags lead with the six tools. The catalog accepts remote servers without a public repository or license. A local container entry would need a public repository with a Dockerfile, so skip it.

**Refresh before testing.** The local entry removes YouTube Transcript from hosted discovery. Copy the revised entry to the fork and repeat validation before the Desktop test. The recorded result below covers the earlier entry. The entry is committed on the fork branch [r3dbars/mcp-registry `add-tooldrawer`](https://github.com/r3dbars/mcp-registry/tree/add-tooldrawer) (commit `6bbb032`, on top of `docker/mcp-registry` `main` at `7acac06`). No pull request is open.

**Local validation, December 19, 2026.** The catalog validator accepted the revised entry using Go 1.27.5 in a temporary copy of the catalog. It checked the YAML, remote configuration, icon and empty tool list. It skipped the license check for this remote server. The fork still contains the earlier version.

**Fork validator, December 18, 2026.** `go run ./cmd/validate --name tooldrawer` (Go 1.27.5) on that branch:

```text
✅ Name is valid
✅ Directory is valid
✅ Title is valid
✅ YAML formatting is valid
✅ Commit pin not required (non-local server)
✅ Secrets are valid
✅ Config env is valid
✅ License validation skipped (remote server)
✅ Icon is valid (SVG)
✅ tools.json is valid. Found 0 tools.
✅ Remote is valid
✅ OAuth dynamic configuration is valid
```

The validator no longer lists the remote's tools when `tools.json` exists, so a direct `initialize` and `tools/list` against `https://tooldrawer.app/mcp` was checked separately the same day: server 0.6.0, 46 tools including `find_tool`, no auth. `go run ./cmd/catalog tooldrawer` wrote `catalogs/tooldrawer/catalog.yaml` with the entry. The catalog import, gateway run and a client call were not tested: they need Docker Desktop.

### Docker Desktop test

Needs Docker Desktop with the MCP Toolkit turned on, Go 1.24 or later and [Task](https://taskfile.dev/).

```sh
git clone -b add-tooldrawer https://github.com/r3dbars/mcp-registry.git
cd mcp-registry
task validate -- --name tooldrawer
task catalog -- tooldrawer
docker mcp catalog import $PWD/catalogs/tooldrawer/catalog.yaml
docker mcp server enable tooldrawer
docker mcp gateway run
```

1. With the gateway running, connect a client to it (Docker Desktop → MCP Toolkit → Clients, for example Claude Desktop or Cursor) and ask: "Use ToolDrawer's find_tool to find a tool that turns text into speech." Expect a `find_tool` call whose first result is Text to Speech (`read_aloud`), as a direct call with `{"query":"turn text into speech"}` returned on December 18.
2. Stop the gateway and run `docker mcp catalog reset`.
3. If `main` has moved and the pull request shows conflicts: `git remote add upstream https://github.com/docker/mcp-registry.git && git fetch upstream && git rebase upstream/main && git push -f`.
4. Open the pull request: [compare `docker/mcp-registry` `main` with `r3dbars:add-tooldrawer`](https://github.com/docker/mcp-registry/compare/main...r3dbars:mcp-registry:add-tooldrawer?expand=1), with the text below. Docker reviews and squashes it.

### Pull request text

Title: `Add ToolDrawer (remote)`

```markdown
Adds ToolDrawer as a remote server.

- Endpoint: `https://tooldrawer.app/mcp` (Streamable HTTP)
- Auth: none. No account or API key.
- Docs: https://tooldrawer.app/docs

ToolDrawer opens small tools in the chat: Text to Speech, Speech to Text, Background Remover, Audio Enhancer and Image Upscaler, plus tools for documents, audio and images. `find_tool` picks the right tool for a job. Files a person chooses in a tool are processed on their own device, not uploaded.

`tools.json` is `[]`, as for other remote servers; the server answers `tools/list` without auth.

Checks:
- `task validate -- --name tooldrawer` passes.
- Imported with `task catalog -- tooldrawer` and `docker mcp catalog import`, enabled with `docker mcp server enable tooldrawer`, ran `docker mcp gateway run` and called `find_tool` from a connected client.
```

Keep the last check only once the Docker Desktop test above has passed.

## mcp.so

Submit form at `https://mcp.so/submit`, type **Remote Server**. It asks for a public GitHub repository URL and reads the description and install config from that README. Use `https://github.com/r3dbars/tooldrawer`. Name: ToolDrawer. Use the one-liner if it asks for a description.

On December 18, 2026 the form offered only paid publishing, $69 or $99 once, and needed a sign-in. No free review was shown. Paying needs the owner's approval.

## mcpservers.org

Form at `https://mcpservers.org/submit`: name, category **Other**, the 97-character sentence, website `https://tooldrawer.app`, registry name `io.github.r3dbars/tooldrawer`, remote supported, a contact address the owner monitors. Choose the free review. The paid option buys faster review and placement.

## PulseMCP

Mirrors official registry entries. Its site blocked automated access, so check by hand a week after publishing. Submit with its form only if the entry has not appeared.

## Cline marketplace

GitHub issue on `cline/mcp-marketplace`, using its server submission form: the repository URL, a 400 × 400 PNG and a reason. The form requires two confirmations: that Cline set the server up using only the README or `llms-install.md`, and that the server is stable. Nobody has run that test in Cline yet, so do not file until the owner has. The repository root has an [llms-install.md](../../llms-install.md) for it, in the mirror from the next release. On December 18, 2026 the published package installed into an empty npm cache and listed its nine tools over stdio. Reason:

> Coding agents often need to produce or check media: narrate a release note, transcribe a recording, cut out a product photo, OCR a screenshot or redact contact details before sharing. ToolDrawer runs these on local files with `npx -y tooldrawer mcp`, with no account or API key.

## awesome-mcp-servers

Pull request to `punkpeye/awesome-mcp-servers`, for the local package. Its contributing guide requires a public repository and a backlink to the server's page under `glama.ai/mcp/servers`, from the README or the website. That page is separate from the connector page above. Glama indexed the repository on December 18, 2026, the day it went public: [glama.ai/mcp/servers/r3dbars/tooldrawer](https://glama.ai/mcp/servers/r3dbars/tooldrawer).

1. Done: the page exists, and the mirror's root carries `glama.json` so `r3dbars` can claim it after signing in to Glama.
2. Done: the public README's Listings section carries the badge and a link to the page.
3. Done: [pull request 23676](https://github.com/punkpeye/awesome-mcp-servers/pull/23676), opened December 18, 2026 from the fork `r3dbars/awesome-mcp-servers`, adds the entry under Text-to-Speech. The list's automated check passed. Its bot asks that Glama has scored the server, so claim the page and check the score if review stalls.
4. Ready in development, not yet mirrored: a root `Dockerfile` and `.dockerignore`. Glama marked the server page "Not graded" because it found no working Docker build, could not inspect it and saw 0 tools. The image runs `tooldrawer mcp` on stdio and answers `initialize` and `tools/list` with all local tools and no model downloads. The tool descriptions and annotations were also rewritten for Glama's tool definition score. After the next release and mirror update, claim the page as `r3dbars`, open its Dockerfile or build settings, start a build from the repository's `Dockerfile`, and check that it lists the tools and shows a grade.

## Smithery

Now part of Arcade. Its publishing docs returned "Not found" on December 18, 2026. Hold until current publishing docs exist. Earlier docs described publishing a hosted Streamable HTTP URL under a namespace and a static server card fallback; the site already serves `/mcp/server-card`.

## LobeHub, MCP Market and cursor.directory

LobeHub has a Submit MCP button and an agent-readable publishing skill. MCP Market and cursor.directory blocked automated access. All three are optional. Check each by hand and use the shared copy above.

## VS Code gallery and Windsurf

VS Code's default MCP gallery and Windsurf, now Devin Desktop, read MCP registries. GitHub's registry draws from the official registry but did not list ToolDrawer on December 18, 2026, and no self-serve request exists. Nothing to submit. Recheck `vscode:mcp/by-name/io.github.r3dbars/tooldrawer` after each release.
