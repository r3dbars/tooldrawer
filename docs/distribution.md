# Where people find ToolDrawer

Checked December 18, 2026, from a signed-out network and official sources. Recheck a row before you act on it. Directory submissions, registry publishing and repository settings belong to the owner. Publishing to npm or an MCP registry is a production release ([AGENTS.md](../AGENTS.md#development-and-releases)).

Per-host acceptance and the Claude and ChatGPT portals are in [directory submission](connector-submission.md).

## Release verification

Compare [health](https://tooldrawer.app/health), the [server card](https://tooldrawer.app/mcp/server-card) and [installation](https://tooldrawer.app/install) with `npm view tooldrawer version engines` and `npx -y tooldrawer list`. Check the same version throughout. The development build has eleven media tools. Each hosted endpoint also offers `find_tool` and `open_tool` for thirteen calls. Local MCP adds `run_batch` to the eleven media tools for twelve calls. The released 0.10.0 package has eight media tools and nine local calls. Directory approval is a separate check.

### Order for a combined release

The owner approves npm, website and registry publication separately or together. Finish QA and any requested preview first.

1. Qualify the clean, pushed `dev` head containing `origin/main`. Run `npm run score:candidate` and verify the package. Record the commit and reviewed archive integrity.
2. For a package change, [rehearse and publish to npm](#publish-the-cli-from-an-agent) from that exact commit. Verify the installed archive before the site advertises it.
3. In the same clean checkout run `npm run release` and use the exact command it prints after approval. The script verifies health and MCP before advancing main and creating the release tag. Review signed-in hosts with `npm run verify:connectors -- --status`.
4. [Publish and verify the MCP Registry entry](#official-mcp-registry) from main after the site is live.

## Listing copy

**ToolDrawer** · Free AI tools that run on your device.

> Read a draft aloud, transcribe a voice memo, clean up a recording, remove a background or enlarge a photo. Choose a file in the browser or chat panel, check the result and save it on your device. No ToolDrawer account or API key required.
>
> Your chat provider receives what you put in chat. The hosted connector receives tool arguments. For a private draft, paste it directly into the website.

[Website](https://tooldrawer.app/) · [Install](https://tooldrawer.app/install) · [Support](https://tooldrawer.app/support) · [Privacy](https://tooldrawer.app/support#privacy) · [npm](https://www.npmjs.com/package/tooldrawer)

Use the [registry manifest](../server.json) for the short description and [plugin icon](../plugin/assets/tooldrawer.png) for the 512 px image.

## GitHub

[r3dbars/tooldrawer](https://github.com/r3dbars/tooldrawer) hosts public development on `dev`. Use a fresh clone with a GitHub no-reply address. Never push private commits, tags or branches. For an outstanding patch, inspect the diff and scan for sensitive data before applying it to a public development branch. Check [Contributing](../CONTRIBUTING.md) for the fork workflow.

Production stays on `main`. Pushes and pull requests run checks only. Both publishing workflows require a manual dispatch from main. Do not change the default branch without checking npm trust and workflow discovery.

#### Publish the CLI from an agent

The workflow checks out the exact reviewed SHA and checks it again before publication. If dev moves, qualify the new candidate before publishing.

**One-time setup for a maintainer.** On the public repository restrict the GitHub environment `npm-publish` to deployments from the branch `main` only. Do not add a reviewer if unattended release is intended. Only trusted maintainers should have write access. In npm package settings, check existing trusted publishers first. Authorize this exact GitHub Actions workflow for direct publishing and complete npm's two-factor prompt. Use the public repository’s publisher even if an older entry has the same repository name. npm binds a validated publisher to the repository ID on its first publish. A replacement repository needs its own connection and a first publish within [two days](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry). Keep account two-factor authentication enabled. No npm token belongs in GitHub secrets or the agent's environment.

```sh
npm trust github tooldrawer --repo r3dbars/tooldrawer --file publish-npm.yml --env npm-publish --allow-publish
```

**For each release**, verify the reviewed version and the SHA-512 integrity from the local `npm pack --json` result for `packages/tooldrawer`. Run the package verifier. Use the approved commit on dev. Check that it still matches origin/dev.

```sh
repo=r3dbars/tooldrawer
public_sha=$(git rev-parse HEAD)
gh workflow run publish-npm.yml --repo "$repo" --ref main \
  -f commit="$public_sha" -f version="$version" -f integrity="$integrity" -f tag=latest
```

The default run is a rehearsal. It checks package metadata, runs the package tests, packs the CLI and does a dry run. After explicit release authorization, add `-f publish=true` to the same command with the same reviewed inputs. Only the separate publish job can request an npm identity. It verifies the archive again and stops if main moved, the version exists or latest would go backwards. A successful run verifies the registry tag and integrity. Check the run conclusion, fetch the public archive and compare it with the reviewed file, then smoke-test a fresh install in audit mode. If verification times out, inspect the registry before retrying.

A release already waiting under npm Staged Packages still needs its own approval. Never restage, reject or replace it as part of enabling this workflow.

Also still open:

- Commit links in older notes point at development commits and do not open in the public repository.
- Upload the social preview under Settings → General → Social preview in the public repository. It is [docs/listings/social-preview.png](listings/social-preview.png): 1280 × 640, the five tool icons and the homepage drawer illustration. Only the owner can set it. It lives outside `public/`, so it never enters the Worker bundle. To change it, edit [social-preview.html](listings/social-preview.html) and render it with Chrome:

  ```sh
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
    --force-device-scale-factor=1 --window-size=1280,640 --virtual-time-budget=2000 \
    --screenshot="$PWD/docs/listings/social-preview.png" "file://$PWD/docs/listings/social-preview.html"
  ```

  For the README, render the same page at 1280 × 440 and save the result as `docs/images/drawer.webp`.

## Official MCP Registry

The registry stores metadata only. It checks that the publisher controls the `io.github.r3dbars` namespace and that npm `tooldrawer@<version>` has a matching `mcpName`. It does not check the remote URL. Sources: [quickstart](https://modelcontextprotocol.io/registry/quickstart), [authentication](https://modelcontextprotocol.io/registry/authentication), [package types](https://modelcontextprotocol.io/registry/package-types). The registry is in preview, so its data can reset.

`.github/workflows/publish-mcp.yml` publishes on manual dispatch from `main`. For 0.10.0 the workflow pins the original deployment ID and manifest digest. For later versions it checks that `/health` reports the workflow's commit, that `/mcp/server-card` matches `server.json` and that npm has the version with the right `mcpName`. It downloads `mcp-publisher` 1.8.36 with a pinned SHA-256, which matches the official checksum file. It signs in with GitHub OIDC and publishes with `--skip-existing`.

1. Verify the approved version has been published to npm and the site release is live. The workflow refuses to run until the live server card matches `server.json`.
2. Dispatch [Publish ToolDrawer to the MCP Registry](https://github.com/r3dbars/tooldrawer/actions/workflows/publish-mcp.yml) on the public repository's `main` after the release. The workflow checks the public registry after publishing. If verification fails, check the listing before retrying. A retry skips a version that already exists.
3. Verify the listing from a signed-out shell:

   ```sh
   curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=tooldrawer"
   ```

   Expect one server named `io.github.r3dbars/tooldrawer` at the released version, with the remote and the npm package.
4. Record the version and date with the release notes.

For a manual publish instead, install `mcp-publisher`, run `mcp-publisher login github` as `r3dbars`, then `mcp-publisher publish` from the repository root. The same release rules apply.

Each later release must bump all three versions together, as [the agent CLI guide](agent-cli.md#maintaining-the-package) describes, and then run the workflow again.

## Additional directories

Checked December 18, 2026. The official registry lists `io.github.r3dbars/tooldrawer` 0.5.2 as latest, with the remote and the npm package. Drafts, install links and owner steps are in [listings](listings/README.md). Do not submit, open pull requests or create accounts on these without Justin's request.

Remote means `https://tooldrawer.app/mcp`. Local means `npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp`.

| # | Target | Who finds us there | Fits | Method | State | Next step |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Install links | Readers of the README and npm page | Remote, local | [Setup by client](listings/install-links.md) | Commands checked against the catalog | Verify in each client |
| 2 | [Glama](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer) | Developers comparing servers | Remote | Registry listing | Check the latest crawl against the live catalog | [Claim instructions](listings/README.md#glama) |
| 3 | [awesome-remote-mcp-servers](https://github.com/punkpeye/awesome-remote-mcp-servers) | GitHub readers looking for hosted servers | Remote | Pull request with Glama badge; tooldrawer.app must link to the Glama listing | [Entry ready](listings/README.md#awesome-remote-mcp-servers). Backlink verified on [the live docs](https://tooldrawer.app/docs#listings) on December 20 | The list requires a star from the submitting account. No star or submission made |
| 4 | [Docker MCP Catalog](https://github.com/docker/mcp-registry) | Docker Desktop MCP Toolkit users | Remote | Pull request with `servers/tooldrawer/` | [Entry ready](listings/docker-mcp-registry/servers/tooldrawer/), passes the catalog validator | Test in Docker Desktop, then open the pull request |
| 5 | Goose and LM Studio links | Desktop agent and local-model users | Remote, local | App deeplinks for web pages and docs | [Links ready](listings/install-links.md) | Use in docs or listings. The site already has the LM Studio remote link |
| 6 | [mcpservers.org](https://mcpservers.org/submit) | Directory browsers | Remote | Web form, free review in about two weeks | Submitted December 20 | Check for approval on January 3, 2027 |
| — | [MCP.Directory](https://mcp.directory/submit) | Directory browsers | Remote | Free review | Receipt confirmed December 20 | Check after December 21 before advertising |
| 7 | [mcp.so](https://mcp.so/submit) | Directory browsers | Remote | Web form that reads a public GitHub README | [Copy ready](listings/README.md#mcpso) | Paid only since December 18, 2026 ($69 or $99). Needs Justin's approval |
| 8 | [PulseMCP](https://www.pulsemcp.com/) | Newsletter and directory readers | Remote, local | Mirrors the official registry | Nothing to prepare | Look for the entry by hand a week after publishing |
| 9 | VS Code gallery, Windsurf (now Devin Desktop) | Editor users browsing built-in MCP lists | Remote, local | Read MCP registries. GitHub's registry draws from the official one | Not listed yet. No request path | Recheck after each release |
| 10 | LobeHub, MCP Market, cursor.directory | Directory browsers | Remote | Submit buttons; two blocked automated access | Shared copy only | Optional. Check by hand |
| — | [Cline marketplace](https://github.com/cline/mcp-marketplace) | Cline users | Local | GitHub issue with a repository URL and a 400 × 400 PNG | [Reason drafted](listings/README.md#cline-marketplace) | Justin tests the install in Cline, then file the issue |
| — | [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers) | GitHub readers | Local | Pull request; public repository and Glama backlink required | [Steps](listings/README.md#awesome-mcp-servers) | [Pull request 23676](https://github.com/punkpeye/awesome-mcp-servers/pull/23676) opened December 18, 2026, under Text-to-Speech. It passed the list's automated check. Watch for review, and for Glama to score the server |
| — | Smithery | Was a large registry; now part of Arcade | Remote | Publishing docs returned "Not found" | — | Hold until current docs exist |

## Channel measurement

Every listing link we place points at the site with a `?via=` label, so `npm run report:channels` can show which listing brings people who run a tool ([telemetry](telemetry-reference.md#channels)). The page reads the label, keeps it only if it is in `VIA_LABELS` ([vocab.js](../src/telemetry/vocab.js)), sends it on the visit's first page view and removes it from the address bar. Canonical addresses never carry it. Visitors without a label are still grouped by referrer category (`search`, `ai_chat`, `mcp_dir`, `github` and so on).

Use these website links. Only the website link carries the label; the remote MCP URL and `npx -y tooldrawer` stay unchanged, because MCP and CLI traffic is counted by client, not by listing.

| Where | Website link |
| --- | --- |
| Glama | `https://tooldrawer.app/?via=glama` |
| Official MCP Registry (`websiteUrl`) | `https://tooldrawer.app`, with no label. `tests/server-manifest.test.mjs` pins the plain address |
| awesome-remote-mcp-servers | `https://tooldrawer.app/?via=awesome_remote` |
| awesome-mcp-servers | `https://tooldrawer.app/?via=awesome_mcp` |
| Docker MCP Catalog | `https://tooldrawer.app/?via=docker` |
| Cline marketplace | `https://tooldrawer.app/?via=cline` |
| mcpservers.org | `https://tooldrawer.app/?via=mcpservers` |
| mcp.so | `https://tooldrawer.app/?via=mcp_so` |
| PulseMCP | `https://tooldrawer.app/?via=pulsemcp` |
| LobeHub | `https://tooldrawer.app/?via=lobehub` |
| MCP Market | `https://tooldrawer.app/?via=mcp_market` |
| cursor.directory | `https://tooldrawer.app/?via=cursor_dir` |
| npm README | `https://tooldrawer.app`, with no label. The report counts these visits as `ref npm` |
| GitHub README and About | `https://tooldrawer.app`, with no label. The report counts these visits as `ref github` |
| Product Hunt | `https://tooldrawer.app/?via=producthunt` |
| Hacker News | `https://tooldrawer.app/?via=hn` |
| Reddit | `https://tooldrawer.app/?via=reddit` |
| Newsletters | `https://tooldrawer.app/?via=newsletter` |
| Demo videos and talks | `https://tooldrawer.app/?via=demo` |

A deep link works the same way: `https://tooldrawer.app/voice?via=glama`. A new listing needs its label added to `VIA_LABELS` and released first; until then the collector refuses the value and the visit counts under its referrer category. Labels are fixed names of places, never a person, campaign text or a link.

The label reaches reports only after a release that includes it, and turning on a new default-on field in production needs Justin's approval at release time. `server.json` and the npm `homepage` are package metadata, so changing their links is part of a package release.

## After each listing goes live

Install it from a fresh, signed-out or unrelated account. Run the discovery prompt and one sample from [directory submission](connector-submission.md#manual-acceptance). Record the public URL, the tested release and the date in the State column of the [directory table](#additional-directories). Add a row for a listing that is not in it yet, such as the Claude or ChatGPT directory.
