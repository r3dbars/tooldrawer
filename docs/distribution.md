# Where people find ToolDrawer

Checked December 18, 2026, from a signed-out network and official sources. Recheck a row before you act on it. Directory submissions, registry publishing and repository settings belong to the owner. Publishing to npm or an MCP registry is a production release ([AGENTS.md](../AGENTS.md#development-and-releases)).

Per-host acceptance and the Claude and ChatGPT portals are in [directory submission](connector-submission.md).

## Release verification

- Check [production health](https://tooldrawer.app/health), the [install page](https://tooldrawer.app/install), and the [server card](https://tooldrawer.app/mcp/server-card) after publishing.
- The npm package provides nine tools and needs Node 20.10 or newer. The current version is the one in `packages/tooldrawer/package.json` and `server.json` ([versions and publishing](agent-cli.md#versions-and-publishing)). Check npm with `npm view tooldrawer version engines`.
- The GitHub repository is private. Its homepage and topics are set, but signed-out visitors cannot view the source.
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
> Use the hosted connector at `https://tooldrawer.app/mcp`, the web app at `https://tooldrawer.app`, or run nine tools on local files with `npx -y tooldrawer`.

**Links** · [Install](https://tooldrawer.app/install) · [Website](https://tooldrawer.app/) · [Guide](https://tooldrawer.app/docs) · [Support](https://tooldrawer.app/support) · hello@tooldrawer.app · [Privacy](https://tooldrawer.app/privacy) · [Terms](https://tooldrawer.app/terms) · [npm](https://www.npmjs.com/package/tooldrawer)

**Icon** · `plugin/assets/tooldrawer.png`, 512 × 512 PNG.

The Claude focused listing needs different copy because it excludes narration and image tools. Use [the Claude listing](connector-submission.md#claude-listing-copy).

## GitHub

A private repository blocks most discovery. The `repository.url` in `server.json` and npm points signed-out visitors to a 404. awesome-mcp-servers accepts only public repositories, and Glama claims repositories through a file at the repository root.

Decide one of these first:

1. **Make the repository public.** Before that, check the history for secrets, model weights and real user data, as [AGENTS.md](../AGENTS.md#privacy-and-repo-hygiene) requires. Then apply the settings below.
2. **Keep it private.** Remove `repository` from `server.json` and `packages/tooldrawer/package.json` in the next release so listings stop linking to a 404. List ToolDrawer as a remote server only, and skip awesome-mcp-servers.

Prepared settings. The owner runs this after deciding on visibility:

```sh
gh repo edit r3dbars/tooldrawer \
  --homepage https://tooldrawer.app \
  --description "Local AI tools for chat and the terminal: voiceovers, transcripts, cleaner audio, cutouts and redaction on your device. Hosted MCP connector, web app and npx CLI. No account or API key." \
  --add-topic mcp,mcp-server,model-context-protocol,mcp-apps,local-ai,on-device-ai,webgpu,text-to-speech,speech-to-text,transcription,background-removal,ocr,redaction,noise-reduction,kokoro,cli
```

The description is 185 characters. GitHub allows 350 and 20 topics. Add a 1280 × 640 social preview under Settings → General with the drawer logo and "Give your AI a tool drawer." The README opening already serves as the landing text.

## Official MCP Registry

The registry stores metadata only. It checks that the publisher controls the `io.github.r3dbars` namespace and that npm `tooldrawer@<version>` has a matching `mcpName`. It does not check the remote URL. Sources: [quickstart](https://modelcontextprotocol.io/registry/quickstart), [authentication](https://modelcontextprotocol.io/registry/authentication), [package types](https://modelcontextprotocol.io/registry/package-types). The registry is in preview, so its data can reset.

`.github/workflows/publish-mcp.yml` publishes on manual dispatch from `main`. It checks that `/health` reports the workflow's commit, that `/mcp/server-card` matches `server.json` and that npm has the version with the right `mcpName`. It downloads `mcp-publisher` 1.8.36 with a pinned SHA-256, which matches the official checksum file. It signs in with GitHub OIDC and publishes with `--skip-existing`.

1. Commit the version bump to `dev`, then release with `npm run release` once Justin approves. The workflow refuses to run until the live server card reports the version in `server.json`.
2. In GitHub, open Actions → **Publish ToolDrawer to the MCP Registry** → Run workflow on `main`. Private repositories have a limited allowance of free Actions minutes. This run takes under a minute.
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

Remote means `https://tooldrawer.app/mcp`. Local means `npx -y tooldrawer mcp`.

| # | Target | Who finds us there | Fits | Method | State | Next step |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | README install buttons for Cursor and VS Code | Developers reading the README or npm page | Remote, local | `https` install links that open the editor's review dialog | [Links ready](listings/install-links.md), round-trip checked | Paste the blocks. The npm README updates with the next package release |
| 2 | [Glama](https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer) | Developers comparing servers by health and tool quality; feeds the awesome lists | Remote | Already listed from the official registry. Claim with `/.well-known/glama.json` | Listed: healthy, 46 tools, quality B. Claim route ready in the Worker | [Claim](listings/README.md#glama), which needs a secret and a release |
| 3 | [awesome-remote-mcp-servers](https://github.com/punkpeye/awesome-remote-mcp-servers) | GitHub readers looking for hosted servers | Remote | Pull request with Glama badge; tooldrawer.app must link to the Glama listing | [Entry ready](listings/README.md#awesome-remote-mcp-servers) | Decide where the site links to Glama, release, then open the pull request |
| 4 | [Docker MCP Catalog](https://github.com/docker/mcp-registry) | Docker Desktop MCP Toolkit users | Remote | Pull request with `servers/tooldrawer/` | [Entry ready](listings/docker-mcp-registry/servers/tooldrawer/), passes the catalog validator | Test in Docker Desktop, then open the pull request |
| 5 | Goose and LM Studio links | Desktop agent and local-model users | Remote, local | App deeplinks for web pages and docs | [Links ready](listings/install-links.md) | Use in docs or listings. The site already has the LM Studio remote link |
| 6 | [mcpservers.org](https://mcpservers.org/submit) | Directory browsers | Remote | Web form, free review in about two weeks | [Copy ready](listings/README.md#mcpserversorg) | Submit with the free plan |
| 7 | [mcp.so](https://mcp.so/submit) | Directory browsers | Remote | Web form that reads a public GitHub README | [Copy ready](listings/README.md#mcpso) | Check whether a website URL is accepted while the repository is private |
| 8 | [PulseMCP](https://www.pulsemcp.com/) | Newsletter and directory readers | Remote, local | Mirrors the official registry | Nothing to prepare | Look for the entry by hand a week after publishing |
| 9 | VS Code gallery, Windsurf (now Devin Desktop) | Editor users browsing built-in MCP lists | Remote, local | Read MCP registries. GitHub's registry draws from the official one | Not listed yet. No request path | Recheck after each release |
| 10 | LobeHub, MCP Market, cursor.directory | Directory browsers | Remote | Submit buttons; two blocked automated access | Shared copy only | Optional. Check by hand |
| — | [Cline marketplace](https://github.com/cline/mcp-marketplace) | Cline users | Local | GitHub issue with a repository URL and a 400 × 400 PNG | Reason drafted | Blocked while the repository is private |
| — | [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers) | GitHub readers | Local | Pull request; public repository and Glama backlink required | — | Blocked while the repository is private |
| — | Smithery | Was a large registry; now part of Arcade | Remote | Publishing docs returned "Not found" | — | Hold until current docs exist |

## After each listing goes live

Install it from a fresh, signed-out or unrelated account. Run the discovery prompt and one sample from [directory submission](connector-submission.md#manual-acceptance). Record the public URL, the tested release and the date in the State column of the [directory table](#additional-directories). Add a row for a listing that is not in it yet, such as the Claude or ChatGPT directory.
