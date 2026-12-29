# Where people find ToolDrawer

Checked December 18, 2026, from a signed-out network and official sources. Recheck a row before you act on it. Directory submissions, registry publishing and repository settings belong to the owner. Publishing to npm or an MCP registry is a production release ([AGENTS.md](../AGENTS.md#development-and-releases)).

Per-host acceptance and the Claude and ChatGPT portals are in [directory submission](connector-submission.md).

## Release verification

Compare [health](https://tooldrawer.app/health), the [server card](https://tooldrawer.app/mcp/server-card) and [installation](https://tooldrawer.app/install) with `npm view tooldrawer version engines` and `npx -y tooldrawer list`. For this build, each hosted endpoint has thirteen calls. Eleven open panels, and the other two are `find_tool` and `open_tool`. The local CLI lists eleven media tools. The local MCP server exposes those eleven plus `run_batch`, twelve calls in all. Directory approval is a separate check.

### Publishing hold

**Only one release can go out from this repository: the npm package `tooldrawer` 0.12.0, once the owner explicitly asks for it.** This page, a merged pull request and a passing check are not that request. Until the owner asks, do not rehearse or publish it. Both go through `publish-npm.yml`, from one exact `main` commit whose Check passed. The workflow refuses every other version, every tag except `latest` and every package file except the reviewed one, in a rehearsal too. Its SHA-512 integrity is pinned in the workflow. Any change to the package, even one that keeps the version, needs a new review and a new pin in its own reviewed change. If the packed file does not match, stop and find out why. Never copy the new value into the workflow to make it pass. A fix released as 0.12.1 would need the same, with the version changed here and in the workflow.

On December 28, 2026, the owner confirmed on npm that the package trusts only that workflow, in the `npm-publish` environment. That environment accepts only `main` and waits for the owner's approval before each publication. An agent never gives that approval or works around it. If either setting changes before 0.12.0 is published, stop and ask the owner.

**Everything else stays on hold:** the website, the MCP Registry and every other npm version. The website release script and the registry workflow were written for an earlier setup with a private development repository and have not been migrated. Do not run `npm run release -- --publish`, dispatch `publish-mcp.yml` or publish by hand. This includes rehearsals. The site release command refuses the public origin.

The owner can lift the rest of the hold after a separate, reviewed change that:

- updates the release script, the publishing workflows and their tests for one repository
- confirms that `main` and `dev` are protected, and that the release script still works with those protections
- confirms who can start a publishing workflow and that npm and the MCP Registry trust only the intended one
- replaces the older release instructions in the other guides and removes this section.

### Order for a combined release

This is the intended order once the whole hold is lifted. The owner approves npm, the website and the registry separately or together, for one exact commit. Merging a pull request approves none of them.

1. Finish QA and any requested preview. Qualify the clean, pushed `dev` commit that contains `origin/main`. Check the version, the results of `npm run score:candidate` and the package verifier. Record the full commit ID and the SHA-512 integrity from `npm pack --json` in `packages/tooldrawer`. Recheck the candidate if it changes.
2. For a new package version, [publish to npm](#publish-the-cli-from-an-agent) and verify the installed files against the candidate. The site must not advertise a version people can't install.
3. Release the website from the same commit. Verify the live release tag, health and server card. Check audit-marked tool calls and `npm run verify:connectors -- --status` separately.
4. [Publish and verify the MCP Registry entry](#official-mcp-registry) after the site is live.

## Listing copy

**ToolDrawer** · Free AI tools that run on your device.

> Read a draft aloud, transcribe a voice memo, clean up a recording, remove a background or enlarge a photo. Caption a video, cut fillers and pauses, reframe it for a vertical screen, find video moments, identify speakers or remove background music. Choose a file in the browser or chat panel, check the result and save it on your device. No ToolDrawer account or API key required.
>
> Your chat provider receives what you put in chat. The hosted connector receives tool arguments. For a private draft, paste it directly into the website.

The eleven tools are Text to Speech, Speech to Text, Background Remover, Clean Up Audio, Image Upscaler, Remove Fillers & Pauses, Add Captions, Reframe Video, Find Video Moments, Identify Speakers and Remove Background Music.

[Website](https://tooldrawer.app/) · [Install](https://tooldrawer.app/install) · [Support](https://tooldrawer.app/support) · [Privacy](https://tooldrawer.app/support#privacy) · [npm](https://www.npmjs.com/package/tooldrawer)

Use the [registry manifest](../server.json) for the short description and [plugin icon](../plugin/assets/tooldrawer.png) for the 512 px image. The registry one-liner must stay at or under 100 characters.

## GitHub

[r3dbars/tooldrawer](https://github.com/r3dbars/tooldrawer) is the public repository for contributions. Its history joins the cleaned development history with the work that was already public. Both stay in place.

- `dev` holds work in progress. Changes arrive through reviewed pull requests, from a fork or a short-lived branch. See [Contributing](../CONTRIBUTING.md#make-a-change).
- `main` holds released work. Only an owner-approved release moves it, and only forward. Nobody pushes to it directly.
- Never force push `dev` or `main`, and never move or reuse a release tag.
- Repository settings, branch rules, access and secrets belong to the owner. Don't loosen a rule to get a push through.

The earlier private development repository is being retired. Its commits have different IDs. Never add it as a remote of a public checkout or push its branches, tags or commits here. To bring over an outstanding patch, apply the reviewed diff to a new branch from `dev`. Scan it with `gitleaks dir --redact .` and check for private names with a list kept outside Git. Investigate every match before you commit. Use a GitHub no-reply address.

### Outside pull requests

Treat a pull request from a fork as untrusted code until someone has read it.

- Read the diff before approving its checks. Look closely at workflows, install scripts, lockfiles, new dependencies and model hashes.
- Run its checks on GitHub's own machines, with read-only access and no secrets. Never use a self-hosted runner or a maintainer's computer for code nobody has reviewed.
- Don't add a `pull_request_target` workflow that checks out or runs the contributor's code.
- Merge into `dev`, never straight into `main`. Merging is not a release.

### Publishing workflows

Publishing is [on hold](#publishing-hold). The npm workflow accepts only the reviewed 0.12.0 file with the `latest` tag, once the owner asks for it. `publish-npm.yml` and `publish-mcp.yml` start only by hand. No push or merge should ever start one. `publish-mcp.yml` still expects the earlier private repository and skips its job here.

#### Publish the CLI from an agent

An agent may publish only the version named in [the hold](#publishing-hold), and only after the owner has explicitly asked for it. The commit must be the exact `main` commit that was reviewed. Holding a GitHub or npm login is not approval. A site release, an npm publication and a registry entry each need the owner's instruction.

Keep these protections:

- Restrict the GitHub environment `npm-publish` to `main` and require the owner's approval for each deployment.
- Trust exactly one GitHub Actions workflow in the npm package settings. Check the existing trusted publishers first. npm binds a publisher to the repository ID, so a replacement repository needs its own connection and a first publish within [two days](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry).
- Keep two-factor authentication on. No npm token belongs in GitHub secrets or the agent's environment.
- Rehearse by default. Publish only the reviewed commit, version and SHA-512 integrity, and let only the publish job request an npm identity.
- Afterward compare the public archive with the reviewed file and smoke-test a fresh install in audit mode. If verification times out, inspect the registry before retrying.

A release already waiting under npm Staged Packages still needs its own approval. Never restage, reject or replace it as part of enabling this workflow.

Also still open:

- Commit IDs in older notes may come from the private repository and do not open here.
- Upload the social preview under Settings → General → Social preview. It is [docs/listings/social-preview.png](listings/social-preview.png): 1280 × 640, the eleven tool icons and the homepage drawer illustration. Only the owner can set it. It lives outside `public/`, so it never enters the Worker bundle. To change it, edit [social-preview.html](listings/social-preview.html) and render it with Chrome:

  ```sh
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
    --force-device-scale-factor=1 --window-size=1280,640 --virtual-time-budget=2000 \
    --screenshot="$PWD/docs/listings/social-preview.png" "file://$PWD/docs/listings/social-preview.html"
  ```

  For the README, render the same page at 1280 × 440 and save the result as `docs/images/drawer.webp`.

## Official MCP Registry

The registry stores metadata only. It checks that the publisher controls the `io.github.r3dbars` namespace and that npm `tooldrawer@<version>` has a matching `mcpName`. It does not check the remote URL. Sources: [quickstart](https://modelcontextprotocol.io/registry/quickstart), [authentication](https://modelcontextprotocol.io/registry/authentication), [package types](https://modelcontextprotocol.io/registry/package-types). The registry is in preview, so its data can reset.

`.github/workflows/publish-mcp.yml` publishes on manual dispatch from `main`. It checks that `/health` reports the workflow's commit, that `/mcp/server-card` matches `server.json` and that npm has the version with the right `mcpName`. It downloads `mcp-publisher` 1.8.36 with a pinned SHA-256, which matches the official checksum file. It signs in with GitHub OIDC and publishes with `--skip-existing`.

This is still part of [the publishing hold](#publishing-hold), and publishing npm 0.12.0 does not change that. Once the registry's hold is lifted and the owner approves the entry:

1. Verify the approved version has been published to npm and the site release is live. The workflow refuses to run until the live server card matches `server.json`.
2. Dispatch the migrated [registry workflow](../.github/workflows/publish-mcp.yml) on `main` after the release. The workflow checks the public registry after publishing. If verification fails, check the listing before retrying. A retry skips a version that already exists.
3. Verify the listing from a signed-out shell:

   ```sh
   curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=tooldrawer"
   ```

   Expect one server named `io.github.r3dbars/tooldrawer` at the released version, with the remote and the npm package.
4. Record the version and date with the release notes.

The hold covers manual publishing too. Afterward, for a manual publish, install `mcp-publisher`, run `mcp-publisher login github` as `r3dbars`, then `mcp-publisher publish` from the repository root. The same release rules apply.

Each later release must bump all three versions together, as [the agent CLI guide](agent-cli.md#maintaining-the-package) describes, and then run the workflow again.

## Additional directories

Checked December 18, 2026. The official registry lists `io.github.r3dbars/tooldrawer` 0.5.2 as latest, with the remote and the npm package. Drafts, install links and owner steps are in [listings](listings/README.md). Do not submit, open pull requests or create accounts on these without Justin's request.

Remote means `https://tooldrawer.app/mcp`. Local means `npx -y --ignore-scripts --fetch-retries=0 tooldrawer@latest mcp`.

| # | Target | Who finds us there | Fits | Method | State | Next step |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Install links | Readers of the README and npm page | Remote, local | [Setup by client](listings/install-links.md) | Commands checked against the catalog | Verify in each client |
| 2 | [Glama](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer) | Developers comparing servers | Remote | Registry listing | Check the latest crawl against the live catalog | [Claim instructions](listings/README.md#glama) |
| 3 | [awesome-remote-mcp-servers](https://github.com/punkpeye/awesome-remote-mcp-servers) | GitHub readers looking for hosted servers | Remote | Pull request with Glama badge; tooldrawer.app must link to the Glama listing | [Entry ready](listings/README.md#awesome-remote-mcp-servers). Backlink verified on [the live docs](https://tooldrawer.app/docs#listings) on December 20 | The list requires a star from the submitting account. No star or submission made |
| 4 | [Docker MCP Catalog](https://github.com/docker/mcp-registry) | Docker Desktop MCP Toolkit users | Remote | Pull request with `servers/tooldrawer/` | [Entry ready](listings/docker-mcp-registry/servers/tooldrawer/) for all eleven tools, passes the catalog checks in `tests/listings.test.mjs` | Test in Docker Desktop, then open the pull request |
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
| MCP.Directory | `https://tooldrawer.app/?via=mcp_directory` |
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
