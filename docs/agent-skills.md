# Media skills over MCP

Try “Turn my finished interview into SRT and WebVTT, then check the first and last cue.” The subtitle skill explains which files to create and how to verify them. A connected client decides whether to load the skill. The hosted panel lets the person choose the recording. The terminal workflow writes both subtitle formats.

## When to write a skill

Follow the [agent-first product rules](app-design.md#agent-first-product-rules). Keep reusable judgment in the skill, such as when to clean up an interview, which file to caption and how to check the last cue. Let local code handle repetition and retries. An agent should also be able to discover a new combination from the tools’ descriptions and schemas without installing a recipe for it.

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
| [Talking-head video](../public/.well-known/agent-skills/talking-head-video/SKILL.md) | A new MP4 without the ums and long pauses, and SRT that matches it if asked |
| [Batch image processing](../public/.well-known/agent-skills/batch-image-processing/SKILL.md) | A folder of cutouts |
| [ToolDrawer](../public/.well-known/agent-skills/tooldrawer/SKILL.md) | Pick a tool when the job spans categories |

## Clean up a talking-head video, then use the result

Try “Take the ums and dead air out of talk.mp4, then make subtitles for the new video.” The agent needs three things from the [talking-head video skill](../public/.well-known/agent-skills/talking-head-video/SKILL.md):

1. **Check that this copy can do it.** Published versions may not have the video command, and this checkout can carry the same version number as one that doesn't. `tooldrawer schema edit-video` fails when it is missing. The command also needs desktop Chrome and downloads about 580 MB the first time. [Set it up from a source checkout](agent-cli.md#edit-video-from-a-source-checkout) until a release has it.
2. **Pass on the returned path.** The result's `path` is the saved MP4. It goes straight into `transcribe` as the input. Transcribing an MP4 needs ffmpeg.
3. **Send word-by-word edits to the editor.** The local command cuts fillers and long pauses only. Cutting a chosen sentence happens in the browser or the hosted panel. The hosted `edit_video` call opens that panel and returns no file.

The subtitles are a separate SRT made from the edited video. Nothing is added to the picture.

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
