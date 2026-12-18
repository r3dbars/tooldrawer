# Where people find ToolDrawer

Checked December 18, 2026, from a signed-out network and official sources. Recheck a row before you act on it. Directory submissions, registry publishing and repository settings belong to the owner. Publishing to npm or an MCP registry is a production release ([AGENTS.md](../AGENTS.md#development-and-releases)).

Per-host acceptance and the Claude and ChatGPT portals are in [directory submission](connector-submission.md).

## Release verification

- Check [production health](https://tooldrawer.app/health), the [install page](https://tooldrawer.app/install), and the [server card](https://tooldrawer.app/mcp/server-card) after publishing.
- npm 0.5.0 provides nine tools. Use Node 20.10 or newer. The 0.5.0 package metadata understates the minimum by one minor version.
- The GitHub repository is private. Its homepage and topics are set, but signed-out visitors cannot view the source.
- Verify the registry after publishing. Claude and ChatGPT require separate submissions and account verification.

## Listing copy

Use the same name and links everywhere. Fit each field to its limit. Run `node -e 'console.log(process.argv[1].length)' "<text>"` when you change one.

**Name** · ToolDrawer

**Registry description** (92 of 100 characters, matches `server.json`) · Transcribe audio, read text aloud, redact PDFs, and remove image backgrounds on your device.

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

1. Commit the 0.5.0 version bump and the workflow to `dev`, then release with `npm run release` once Justin approves. The workflow refuses to run until the live server card says 0.5.0.
2. In GitHub, open Actions → **Publish ToolDrawer to the MCP Registry** → Run workflow on `main`. Private repositories have a limited allowance of free Actions minutes. This run takes under a minute.
3. Verify the listing from a signed-out shell:

   ```sh
   curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=tooldrawer"
   ```

   Expect one server named `io.github.r3dbars/tooldrawer` at the released version, with the remote and the npm package.
4. Record the version and date with the release notes.

For a manual publish instead, install `mcp-publisher`, run `mcp-publisher login github` as `r3dbars`, then `mcp-publisher publish` from the repository root. The same release rules apply.

Each later release must bump all three versions together, as [the agent CLI guide](agent-cli.md#maintaining-the-package) describes, and then run the workflow again.

## Community registries

None of these needs a submission from us if the official registry entry exists, except where noted. Do not submit, open pull requests or create accounts on them without Justin's request.

| Registry | How it lists servers | What we prepare |
| --- | --- | --- |
| [Glama](https://glama.ai/mcp/servers) | Lists connectors under their official registry names. Maintainers claim a repository with `glama.json` at its root ([Glama's guide](https://glama.ai/blog/2025-07-08-what-is-glamajson)) or a remote connector with `/.well-known/glama.json` on the domain. | After the registry entry appears, find the listing and claim it. A public repository uses `{"$schema": "https://glama.ai/mcp/schemas/server.json", "maintainers": ["r3dbars"]}`. A private one uses the claim token Glama shows, served from the Worker. |
| [PulseMCP](https://www.pulsemcp.com/) | Its [sub-registry API](https://www.pulsemcp.com/api/docs/v0.1) mirrors `server.json` entries published to the official registry. Its submit page blocked automated access on December 18, 2026. | Nothing beyond the official registry. Check for the entry a week after publishing. |
| [awesome-remote-mcp-servers](https://github.com/punkpeye/awesome-remote-mcp-servers) | Pull request. Entries carry a Glama connector badge. | One line: name, `https://tooldrawer.app/mcp`, the 166-character one-liner. Submit after the Glama listing exists. |
| [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers) | Pull request. Requires a public repository and a backlink to the Glama listing ([contributing guide](https://github.com/punkpeye/awesome-mcp-servers/blob/main/CONTRIBUTING.md)). | Blocked while the repository is private. Remote-only servers belong in the list above. |
| Smithery | smithery.ai now says it is part of Arcade. Its publishing docs page returned "Not found" on December 18, 2026. | Hold. Recheck the official docs before preparing anything. |
| mcp.so | Has a submit form. No official ingest rules found. | Optional. Use the one-liner and links. |

## After each listing goes live

Install it from a fresh, signed-out or unrelated account. Run the discovery prompt and one sample from [directory submission](connector-submission.md#manual-acceptance). Record the public URL, the tested release and the date in the status table.
