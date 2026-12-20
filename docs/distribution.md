# Where people find ToolDrawer

Checked December 18, 2026, from a signed-out network and official sources. Recheck a row before you act on it. Directory submissions, registry publishing and repository settings belong to the owner. Publishing to npm or an MCP registry is a production release ([AGENTS.md](../AGENTS.md#development-and-releases)).

Per-host acceptance and the Claude and ChatGPT portals are in [directory submission](connector-submission.md).

YouTube Transcript is off the hosted `/mcp` endpoint (decided 2026-12-18, for ChatGPT review §3.5) and stays on the website and the CLI. Listings that describe the hosted server should not promise YouTube in chat. The change goes live with the next approved release.

## Release verification

- Check [production health](https://tooldrawer.app/health), the [install page](https://tooldrawer.app/install), and the [server card](https://tooldrawer.app/mcp/server-card) after publishing.
- The npm package provides ten tools and declares Node 20.10 or newer in `engines`, the real minimum (0.5.0 declared 20.9). The current version is the one in `packages/tooldrawer/package.json` and `server.json` ([versions and publishing](agent-cli.md#versions-and-publishing)). Check npm with `npm view tooldrawer version engines`.
- The public source is [r3dbars/tooldrawer](https://github.com/r3dbars/tooldrawer), a mirror of the released commit. Development stays in the private `r3dbars/tooldrawer-dev`.
- Verify the registry after publishing. Claude and ChatGPT require separate submissions and account verification.

## Listing copy

Use the same name and links everywhere. Fit each field to its limit. Run `node -e 'console.log(process.argv[1].length)' "<text>"` when you change one.

**Name** · ToolDrawer

**Registry description** (93 of 100 characters, matches `server.json`) · On-device AI tools for transcripts, voiceovers, audio, photos, PDFs, OCR, redaction and CSVs.

**One-liner for the full server** (166 characters) · Voiceovers, transcripts, cleaner audio, background removal and redaction that run on your device. Works in Claude, ChatGPT, your browser and the terminal. No account.

**Long description for the full server**

> ToolDrawer opens small, focused tools inside your chat or browser. Turn a script into a WAV voiceover, transcribe a recording, reduce background noise, cut a product out of a photo or cover contact details on a screenshot before you share it.
>
> Files you choose in a ToolDrawer panel are processed on your device. Models download once on first use. Your chat provider receives what you type in chat, and ToolDrawer's server receives tool arguments such as text sent for narration. No ToolDrawer account, API key or subscription is required.
>
> Use the hosted connector at `https://tooldrawer.app/mcp`, the web app at `https://tooldrawer.app`, or run ten tools on local files with `npx -y tooldrawer`.

**Links** · [Install](https://tooldrawer.app/install) · [Website](https://tooldrawer.app/) · [Guide](https://tooldrawer.app/docs) · [Support](https://tooldrawer.app/support) · hello@tooldrawer.app · [Privacy](https://tooldrawer.app/privacy) · [Terms](https://tooldrawer.app/terms) · [npm](https://www.npmjs.com/package/tooldrawer)

**Icon** · `plugin/assets/tooldrawer.png`, 512 × 512 PNG.

The Claude focused listing needs different copy because it excludes narration and image tools. Use [the Claude listing](connector-submission.md#claude-listing-copy).

## GitHub

Public since December 18, 2026. [r3dbars/tooldrawer](https://github.com/r3dbars/tooldrawer) holds one clean commit per release, so the `repository.url` in `server.json` and npm now opens for signed-out visitors. Development, pull requests and release tags stay in the private `r3dbars/tooldrawer-dev`. The two repositories share no history.

The public repository refuses every branch except `main`, every tag, and any push that is not a fast-forward of `main`. This stops a stale clone from publishing the private history. Do not loosen those rules or add the public repository as a remote of a development checkout.

Update the mirror after a release, only when Justin asks:

```sh
sha=$(git rev-parse origin/main)                      # the released commit, in the development checkout
cd <public checkout> && git pull --ff-only
git rm -rq . && git -C <development checkout> archive "$sha" | tar -x -C .
gitleaks dir --redact .                               # then search for names that must stay private
git add -A && git commit -m "ToolDrawer <version>" && git push origin main
```

Keep the list of names to search for outside Git. Author the commit with a GitHub no-reply address. Fix anything the scan finds in the development repository first, release again, then mirror.

### Publishing workflows and the two repositories

Checked December 18, 2026. Both workflows guard on `github.repository == 'r3dbars/tooldrawer'`, the name the development repository had when they were written. That name now belongs to the mirror. The mirror receives both files with every update because `git archive` includes `.github/`.

| Workflow | In `tooldrawer-dev` | In the mirror |
| --- | --- | --- |
| `publish-cli.yml` (npm) | Skipped by the guard | Can run by manual dispatch on `main`. The `cli-v*` tag trigger never fires, because the mirror refuses tags. The offline test step passed on a `git archive` tree |
| `publish-mcp.yml` (MCP Registry) | Skipped by the guard | Fails its first check. `/health` reports the development commit as `release` (`6086a8f7`), while the mirror's `main` is its own commit (`25df8e1a`) |

So the MCP Registry workflow cannot publish from either repository as written, and the npm workflow can run only in the mirror. npm 0.5.2 and the registry entry were published before the rename.

Decisions for Justin before the next package or registry release. Neither is changed here:

- **npm.** npm trusted publishing matches the repository and workflow file in its settings. They were set before the rename, so check them on npmjs.com before relying on either repository. Publishing from `tooldrawer-dev` needs the guard and npm's trusted publisher changed together. Publishing from the public mirror could also turn provenance back on, since the `--provenance=false` comment applies only to private repositories.
- **MCP Registry.** Either change the guard to `r3dbars/tooldrawer-dev`, where `main` is the commit `/health` reports, or keep the mirror and replace the commit check with a version check. The registry's GitHub OIDC login is expected to grant the `io.github.r3dbars` namespace from any repository the account owns. Confirm on the first run. Until then, use the manual publish below.

Also still open:

- Commit links in older notes point at development commits and do not open in the mirror.
- Upload the social preview under Settings → General → Social preview in the mirror. It is [docs/listings/social-preview.png](listings/social-preview.png): 1280 × 640, the drawer logo and "Give your AI a tool drawer." Only the owner can set it. It lives outside `public/`, so it never enters the Worker bundle. To change it, edit [social-preview.html](listings/social-preview.html) and render it with Chrome:

  ```sh
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
    --force-device-scale-factor=1 --window-size=1280,640 --virtual-time-budget=2000 \
    --screenshot="$PWD/docs/listings/social-preview.png" "file://$PWD/docs/listings/social-preview.html"
  ```

  The image shows five named tools plus 39. Refresh it before submission to match the hosted catalog, which now has 45 panels.

## Official MCP Registry

The registry stores metadata only. It checks that the publisher controls the `io.github.r3dbars` namespace and that npm `tooldrawer@<version>` has a matching `mcpName`. It does not check the remote URL. Sources: [quickstart](https://modelcontextprotocol.io/registry/quickstart), [authentication](https://modelcontextprotocol.io/registry/authentication), [package types](https://modelcontextprotocol.io/registry/package-types). The registry is in preview, so its data can reset.

`.github/workflows/publish-mcp.yml` publishes on manual dispatch from `main`. It checks that `/health` reports the workflow's commit, that `/mcp/server-card` matches `server.json` and that npm has the version with the right `mcpName`. It downloads `mcp-publisher` 1.8.36 with a pinned SHA-256, which matches the official checksum file. It signs in with GitHub OIDC and publishes with `--skip-existing`.

1. Bump the versions on `dev`, then release with `npm run release` once Justin approves. The workflow refuses to run until the live server card matches `server.json`.
2. In GitHub, open Actions → **Publish ToolDrawer to the MCP Registry** → Run workflow on `main`. This run takes under a minute. It cannot pass in either repository until its guard is decided, as [above](#publishing-workflows-and-the-two-repositories) explains. Use the manual publish until then.
3. Verify the listing from a signed-out shell:

   ```sh
   curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=tooldrawer"
   ```

   Expect one server named `io.github.r3dbars/tooldrawer` at the released version, with the remote and the npm package.
4. Record the version and date with the release notes.

For a manual publish instead, install `mcp-publisher`, run `mcp-publisher login github` as `r3dbars`, then `mcp-publisher publish` from the repository root. The same release rules apply.

Each later release must bump all three versions together, as [the agent CLI guide](agent-cli.md#maintaining-the-package) describes, and then run the workflow again.

## Additional directories

Checked December 18, 2026. The official registry lists `io.github.r3dbars/tooldrawer` 0.5.2 as latest, with the remote and the npm package. Drafts, install links and owner steps are in [listings](listings/README.md). The [publish packet](listings/publish-packet.md) ranks every channel by reach per hour of Justin's time and has the exact copy and checks for each step. Do not submit, open pull requests or create accounts on these without Justin's request.

Remote means `https://tooldrawer.app/mcp`. Local means `npx -y tooldrawer mcp`.

| # | Target | Who finds us there | Fits | Method | State | Next step |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | README install buttons for Cursor and VS Code | Developers reading the README or npm page | Remote, local | `https` install links that open the editor's review dialog | In both READMEs on `dev`, [round-trip checked](listings/install-links.md) | The GitHub README shows them after the next mirror update, the npm page after the next package release |
| 2 | [Glama](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer) | Developers comparing servers by health and tool quality; feeds the awesome lists | Remote | Already listed from the official registry. Claim with `/.well-known/glama.json` | Listed: healthy, 46 tools, quality B. Claim route ready in the Worker | [Claim](listings/README.md#glama), which needs a secret and a release |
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

Every link we place points at the site with a `?via=` label, so `npm run report:channels` can show which listing brings people who run a tool ([telemetry](telemetry.md#channels)). The page reads the label, keeps it only if it is in `VIA_LABELS` ([vocab.js](../src/telemetry/vocab.js)), sends it on the visit's first page view and removes it from the address bar. Canonical addresses never carry it. Visitors without a label are still grouped by referrer category (`search`, `ai_chat`, `mcp_dir`, `github` and so on).

Use these website links. Only the website link carries the label; the remote MCP URL and `npx -y tooldrawer` stay unchanged, because MCP and CLI traffic is counted by client, not by listing.

| Where | Website link |
| --- | --- |
| Glama | `https://tooldrawer.app/?via=glama` |
| Official MCP Registry (`websiteUrl`) | `https://tooldrawer.app/?via=mcp_registry` |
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
| npm README | `https://tooldrawer.app/?via=npm` |
| GitHub README and About | `https://tooldrawer.app/?via=github` |
| Product Hunt | `https://tooldrawer.app/?via=producthunt` |
| Hacker News | `https://tooldrawer.app/?via=hn` |
| Reddit | `https://tooldrawer.app/?via=reddit` |
| Newsletters | `https://tooldrawer.app/?via=newsletter` |
| Demo videos and talks | `https://tooldrawer.app/?via=demo` |

A deep link works the same way: `https://tooldrawer.app/voice?via=glama`. A new listing needs its label added to `VIA_LABELS` and released first; until then the collector refuses the value and the visit counts under its referrer category. Labels are fixed names of places, never a person, campaign text or a link.

The label reaches reports only after a release that includes it, and turning on a new default-on field in production needs Justin's approval at release time. `server.json` and the npm `homepage` are package metadata, so changing their links is part of a package release.

## After each listing goes live

Install it from a fresh, signed-out or unrelated account. Run the discovery prompt and one sample from [directory submission](connector-submission.md#manual-acceptance). Record the public URL, the tested release and the date in the State column of the [directory table](#additional-directories). Add a row for a listing that is not in it yet, such as the Claude or ChatGPT directory.
