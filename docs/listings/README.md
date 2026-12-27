# Listing drafts for MCP directories

Drafts for directories other than Claude and ChatGPT, checked December 18, 2026. The order and status are in [distribution](../distribution.md#additional-directories). MCPServers.org and MCP.Directory confirmed receipt on December 20, so do not submit there again. Check both on January 3, 2027. Submitting, opening a pull request elsewhere or creating an account needs the owner.

- [Release order](release-order.md): the owner's steps for the next npm, site and registry release
- [Install links](install-links.md) for Cursor, VS Code, LM Studio and Goose
- [Docker MCP Catalog entry](docker-mcp-registry/servers/tooldrawer/), with [what to refresh, test steps and pull request text](#docker-mcp-catalog)

## Shared copy

Use the [current listing copy](../distribution.md#listing-copy) and [tool names](../../README.md#tool-reference). The examples below match the eleven-tool catalog. The test results and status notes around them are from December 2026. Recheck live listings before using them. `tests/listings.test.mjs` fails when a draft falls behind the live catalog.

## Glama

Compare the [remote listing](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer) with [live health](https://tooldrawer.app/health). Both hosted endpoints list the [current tools](../../README.md#tool-reference) plus `find_tool` and `open_tool`. Recheck the grade after a crawl.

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
- [ToolDrawer](https://tooldrawer.app/?via=awesome_remote) `https://tooldrawer.app/mcp`
  [![ToolDrawer MCP connector](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer)
  🔓 - Voiceovers, transcripts, cleaner audio, cutouts, upscaling, captions, video, speakers and music that run on your device.
```

Pull request title · Add ToolDrawer to Multimedia

Pull request body:

> Adds ToolDrawer, a no-auth Streamable HTTP server at `https://tooldrawer.app/mcp`. It opens eleven tools: Text to Speech, Speech to Text, Background Remover, Clean Up Audio, Image Upscaler, Remove Fillers & Pauses, Add Captions, Reframe Video, Find Video Moments, Identify Speakers and Remove Background Music. Files chosen in a tool are processed on the user's device.
>
> Glama connector: https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer
> Page on our site linking to it: https://tooldrawer.app/docs#listings

## Docker MCP Catalog

Remote entry in [docker-mcp-registry/servers/tooldrawer](docker-mcp-registry/servers/tooldrawer/): `server.yaml`, `tools.json` (`[]`, as the catalog requires for remote servers) and `readme.md`. The catalog accepts remote servers without a public repository or license. A local container entry would need a public repository with a Dockerfile, so skip it.

This entry lists all eleven current tools. Copy it to the fork branch [r3dbars/mcp-registry `add-tooldrawer`](https://github.com/r3dbars/mcp-registry/tree/add-tooldrawer), which holds an older one (commit `6bbb032`), and validate it again. No pull request is open. `tests/listings.test.mjs` checks the YAML, empty `tools.json` and catalog coverage here so the draft cannot fall behind.

The catalog's validator accepted a five-tool version of this entry on December 19, 2026. It checks the YAML, the remote configuration and the icon. It does not list the remote's tools when `tools.json` exists, so check `tools/list` on `https://tooldrawer.app/mcp` separately. The catalog import, a gateway run and a client call have not been tested. They need Docker Desktop.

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
- Website: https://tooldrawer.app/?via=docker

ToolDrawer opens eleven tools in the chat: Text to Speech, Speech to Text, Background Remover, Clean Up Audio, Image Upscaler, Remove Fillers & Pauses, Add Captions, Reframe Video, Find Video Moments, Identify Speakers and Remove Background Music. `find_tool` picks the right tool for a job. Files a person chooses in a tool are processed on their own device, not uploaded.

`tools.json` is `[]`, as for other remote servers; the server answers `tools/list` without auth.

Checks:
- `task validate -- --name tooldrawer` passes.
- Imported with `task catalog -- tooldrawer` and `docker mcp catalog import`, enabled with `docker mcp server enable tooldrawer`, ran `docker mcp gateway run` and called `find_tool` from a connected client.
```

Keep the last check only once the Docker Desktop test above has passed.

## mcp.so

Submit form at `https://mcp.so/submit`, type **Remote Server**. It asks for a public GitHub repository URL and reads the description and install config from that README. Use `https://github.com/r3dbars/tooldrawer`. Name: ToolDrawer. Use the [registry one-liner](../../server.json) if it asks for a description. Website: `https://tooldrawer.app/?via=mcp_so`.

On December 18, 2026 the form offered only paid publishing, $69 or $99 once, and needed a sign-in. No free review was shown. Paying needs the owner's approval.

## mcpservers.org

Form at `https://mcpservers.org/submit`: name, category **Other**, the [registry one-liner](../../server.json), website `https://tooldrawer.app/?via=mcpservers`, registry name `io.github.r3dbars/tooldrawer`, remote supported, a contact address the owner monitors. Choose the free review. The paid option buys faster review and placement.

## MCP.Directory

Form at `https://mcp.directory/submit`. Website: `https://tooldrawer.app/?via=mcp_directory`. Receipt confirmed December 20, 2026. Do not submit again. Check for approval on January 3, 2027.

## PulseMCP

Mirrors official registry entries. Its site blocked automated access, so check by hand a week after publishing. Submit with its form only if the entry has not appeared.

## Cline marketplace

GitHub issue on `cline/mcp-marketplace`, using its server submission form: the repository URL, a 400 × 400 PNG and a reason. The form requires two confirmations: that Cline set the server up using only the README or `llms-install.md`, and that the server is stable. Nobody has run that test in Cline yet, so do not file until the owner has. The repository root has an [llms-install.md](../../llms-install.md) for it, in the mirror from the next release. On December 18, 2026 the published package installed into an empty npm cache and listed its nine tools over stdio. Reason:

> Coding agents often need to produce or check media: narrate a release note, transcribe a recording, clean up a voice memo, cut out a product photo, enlarge a small image, caption a clip, cut fillers, reframe a video, find a scene, label speakers or strip music. ToolDrawer runs these on local files as a local MCP server, with no account or API key.

Website: `https://tooldrawer.app/?via=cline`.

## awesome-mcp-servers

Pull request to `punkpeye/awesome-mcp-servers`, for the local package. Its contributing guide requires a public repository and a backlink to the server's page under `glama.ai/mcp/servers`, from the README or the website. That page is separate from the connector page above. Glama indexed the repository on December 18, 2026, the day it went public: [glama.ai/mcp/servers/r3dbars/tooldrawer](https://glama.ai/mcp/servers/r3dbars/tooldrawer).

1. Done: the page exists, and the mirror's root carries `glama.json` so `r3dbars` can claim it after signing in to Glama.
2. Check the badge requirement before submission. The current README links to setup instructions directly.
3. Done: [pull request 23676](https://github.com/punkpeye/awesome-mcp-servers/pull/23676), opened December 18, 2026 from the fork `r3dbars/awesome-mcp-servers`, adds the entry under Text-to-Speech. The list's automated check passed. Its bot asks that Glama has scored the server, so claim the page and check the score if review stalls.
4. Ready in development, not yet mirrored: a root `Dockerfile` and `.dockerignore`. Glama marked the server page "Not graded" because it found no working Docker build, could not inspect it and saw 0 tools. The image runs `tooldrawer mcp` on stdio and answers `initialize` and `tools/list` with all local tools and no model downloads. The tool descriptions and annotations were also rewritten for Glama's tool definition score. After the next release and mirror update, claim the page as `r3dbars`, open its Dockerfile or build settings, start a build from the repository's `Dockerfile`, and check that it lists the tools and shows a grade.

Website: `https://tooldrawer.app/?via=awesome_mcp`.

## Smithery

Now part of Arcade. Its publishing docs returned "Not found" on December 18, 2026. Hold until current publishing docs exist. Earlier docs described publishing a hosted Streamable HTTP URL under a namespace and a static server card fallback; the site already serves `/mcp/server-card`.

## LobeHub, MCP Market and cursor.directory

LobeHub has a Submit MCP button and an agent-readable publishing skill. MCP Market and cursor.directory blocked automated access. All three are optional. Check each by hand and use the shared copy above. Website links: `https://tooldrawer.app/?via=lobehub`, `https://tooldrawer.app/?via=mcp_market`, `https://tooldrawer.app/?via=cursor_dir`.

## VS Code gallery and Windsurf

VS Code's default MCP gallery and Windsurf, now Devin Desktop, read MCP registries. GitHub's registry draws from the official registry but did not list ToolDrawer on December 18, 2026, and no self-serve request exists. Nothing to submit. Recheck `vscode:mcp/by-name/io.github.r3dbars/tooldrawer` after each release.
