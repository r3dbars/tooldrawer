# Media skills over MCP

Try “Turn my finished interview into SRT and WebVTT, then check the first and last cue.” The subtitle skill explains which files to create and how to verify them. A connected client decides whether to load the skill. The hosted panel lets the person choose the recording. The terminal workflow writes both subtitle formats.

## Browse before installing

From a checkout, list skills with `npx skills add . --list`. To install only one in a project, inspect its Markdown and run `npx skills add . --skill subtitle-generator`. For the public mirror replace the dot with `r3dbars/tooldrawer` once the wanted skill appears in its list. A listing in a repository does not imply inclusion in a searchable directory.

| Workflow | Result |
| --- | --- |
| [Podcast production](../public/.well-known/agent-skills/podcast-production/SKILL.md) | Separate narration, cleaned speech and interview text |
| [Free text to speech](../public/.well-known/agent-skills/free-text-to-speech/SKILL.md) | English narration WAV |
| [Meeting transcription](../public/.well-known/agent-skills/meeting-transcription/SKILL.md) | Checked plain text |
| [Product photography](../public/.well-known/agent-skills/product-photography/SKILL.md) | Two transparent PNG sizes |
| [Audio cleanup](../public/.well-known/agent-skills/audio-cleanup/SKILL.md) | Clean WAV with optional shorter edit |
| [Subtitle generator](../public/.well-known/agent-skills/subtitle-generator/SKILL.md) | SRT and WebVTT |
| [Batch image processing](../public/.well-known/agent-skills/batch-image-processing/SKILL.md) | A folder of cutouts |
| [ToolDrawer](../public/.well-known/agent-skills/tooldrawer/SKILL.md) | Pick a tool when the job spans categories |

Edit Video has no workflow skill of its own. It runs in the browser and hosted panels, with no terminal command. The ToolDrawer skill sends video jobs there.

## Protocol walkthrough

Check for the [Skills extension](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills) in the initialize response under capabilities.extensions. A client that sees `io.modelcontextprotocol/skills` can issue the following requests on either hosted route or the local stdio server built from this source. Check the capability on installed versions before relying on it.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"skills/list","params":{}}
{"jsonrpc":"2.0","id":2,"method":"skills/get","params":{"uri":"skill://tooldrawer/subtitle-generator/SKILL.md"}}
{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"skill://tooldrawer/subtitle-generator/SKILL.md"}}
```

The first reply lists the skills. The second describes one skill and its file digest and size. The third returns its Markdown. Verify the bytes and frontmatter before using a skill, keep approval scoped to the originating server, and review any shell commands before execution. Each skill is self-contained. The optional directory reader is absent. Hosted resources/list keeps its single UI panel for existing chat clients.

## Maintain the catalog

Edit Markdown under `public/.well-known/agent-skills`, then run `node scripts/build-agent-skills.mjs` and `node scripts/build-agent-skills.mjs --check`. These rebuild and compare the public discovery index and packaged copy. Run the stdio and hosted tests before release.

Run `node scripts/discovery/check-listings.mjs` to inspect public listing text. A version string may be historical. Inspect the actual installation instructions and test them separately.
