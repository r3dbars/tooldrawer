# Media skills over MCP

Try “Turn my finished interview into SRT and WebVTT, then check the first and last cue.” The subtitle skill explains which files to create and how to verify them. A connected client decides whether to load the skill. The hosted panel lets the person choose the recording. The terminal workflow writes both subtitle formats.

## Personal skill from `tooldrawer install`

`tooldrawer install` writes a compact `SKILL.md` that coding and chat agents load from disk. The YAML `description` is what they read before opening the body, so it names the 11 local jobs (voiceover, transcripts or subtitles, speakers, hiss or fan noise, music-bed, filler and pause cuts, captions, 9:16 reframe, highlights, transparent PNG cutouts, upscaling up to 4×) and the jobs this catalog does not do (writing, code, PDFs, translation, trim-to-time, voice cloning, generating images or music). Local MCP instructions add the remaining refusals (Office, summaries, GIFs, compress, pitch-shift, frame rate).

When the local MCP server is connected, the skill tells the agent to call the matching tool on the file it already has. It must not shell out to ffmpeg or write a one-off script for a job those tools already do. Use `--no-skill` to set up the server alone.

The table shows 0.12.0 and later. With default settings, versions 0.11.0 and 0.11.1 use just the shared `~/.agents` copy for Cursor, Codex, Gemini CLI and VS Code. Their shorter guide has different examples. Check `skills[]` in the dry run before looking for a file.

| Host | Skill file |
| --- | --- |
| Claude Code | `~/.claude/skills/tooldrawer/SKILL.md` (`CLAUDE_CONFIG_DIR` when set) |
| Codex | `$CODEX_HOME/skills/tooldrawer/SKILL.md` (default `~/.codex`) and `~/.agents/skills/tooldrawer/SKILL.md` |
| Gemini CLI | `~/.gemini/skills/tooldrawer/SKILL.md` (`$GEMINI_CLI_HOME/.gemini` when set) and `~/.agents/skills/tooldrawer/SKILL.md` |
| Cursor | `~/.cursor/skills/tooldrawer/SKILL.md` (the folder that can sync to Cloud Agents) and `~/.agents/skills/tooldrawer/SKILL.md` |
| VS Code | `~/.agents/skills/tooldrawer/SKILL.md` (`COPILOT_HOME` when set) |
| Claude Desktop | MCP server only |

The shared `~/.agents` copy is the Agent Skills user folder other compatible agents may also scan. Restart the agent after install. Personal edits are kept. `install --dry-run --json` lists exact paths in `skills[]`. The longer workflow skills below stay available through `npx skills add` and MCP `skills/list`.

### Refresh an existing guide

After updating ToolDrawer, preview which guides would change. Run the second command to review and confirm.

```sh
tooldrawer install --refresh-skill --dry-run --json
tooldrawer install --refresh-skill
```

This checks the supported skill folders without reading MCP settings or launching a client or server. To check one client and any shared copy it uses, name it after `install`, for example `tooldrawer install codex --refresh-skill`. Other agents can read the same shared guide.

The installer backs up and replaces a guide only if its checksum still matches and the guide differs from the one this CLI generates. Missing guides stay missing. Edited, unmarked, linked and read-only files stay in place. Use `--yes` to confirm outside a terminal. Restart the agent to load a changed guide.

## How can I finish a folder of files locally for free?

Give the agent the folder and the result you want. The skill in this checkout shows three pairs of commands. Each pair saves an intermediate file the next command can open. The local CLI and MCP server can repeat the pair without a ToolDrawer account or API key.

For one file, use fresh output paths. With CLI `--json`, pass `path` to the next step only when `ok` is true. With local MCP, check that `isError` is not true and use `structuredContent.path`. If the second step fails, keep the first file and retry just the failed step.

Agent setup can start a server through `npx` without adding `tooldrawer` to your shell. If the package is already cached, replace `tooldrawer` below with `npx --offline -y --ignore-scripts tooldrawer@latest`. Run `list --json` to see the commands, then `schema transcribe` or the equivalent for your tool to check its limits.

For a folder, choose one of these commands. They need the [models cached already](agent-cli.md#work-offline-or-retry-a-download).

| Ask for | Run locally | Check before handing it back |
| --- | --- | --- |
| Enlarge each small product cutout and keep the background transparent | `tooldrawer batch photos/ --steps cutout,upscale -o products --offline --json` | The cutout must fit 12 MB, 1,024 pixels per side and 600,000 pixels total. Compare edges on light and dark backgrounds in both PNGs. |
| Reduce fan noise and give me subtitles for the cleaned recordings | `tooldrawer batch recordings/ --steps clean-audio,transcribe --format srt -o interviews --offline --json` | Use English speech up to 12 hours per file. Non-WAV input needs FFmpeg. Replay the cleaned WAV at the first and last SRT cues and listen for clipped words. |
| Make my wide clips vertical with captions on the picture | `tooldrawer batch clips/ --steps reframe-video,add-captions -o vertical --offline --json` | Use English MP4s with audio up to 30 minutes. Check [video requirements](agent-cli.md#video-in-restricted-terminals). Play the final 9:16 MP4 and check framing and caption timing, especially at the end. |

For outlined artwork with a flat background and matching opaque corners, try `--solid-background` in a separate output folder. Inspect the cutout before enlarging a whole set. A faint border can become obvious when enlarged. Check `tooldrawer upscale --help` for the limit. Versions 0.11.0 and 0.11.1 enlarge up to 3× and this checkout goes up to 4×.

For separate subtitles on a vertical clip, replace `add-captions` with `transcribe` and add `--format srt`. If the person also wants to cut pauses, edit the video first so the words match the shorter timeline. `clean-audio` saves only sound, so it cannot feed a video step.

For local MCP, use [`run_batch`](agent-cli.md#many-files-in-one-command) with the same steps. For example, substitute the chosen absolute paths for the recording job.

```json
{"name":"run_batch","arguments":{"inputs":["/work/recordings"],"steps":["clean-audio","transcribe"],"format":"srt","outputDir":"/work/interviews","offline":true}}
```

Check `failed`, `pending` and `omitted` alongside `ok`. A folder scan skips subfolders and hidden entries. Get each successful item's paths from `outputs` in the manifest at `manifestPath`. Report the files and any failures without pasting transcripts. Fix failed inputs and repeat the same job to keep verified successes.

## When to write a skill

Follow the [agent-first product rules](app-design.md#agent-first-product-rules). Keep reusable judgment in the skill, such as when to clean up an interview, which file to caption and how to check the last cue. Let local code handle repetition and retries. An agent should also be able to discover a new combination without installing a recipe for it. In this source checkout, [`list` and `schema`](agent-cli.md#find-the-next-step) say what each tool opens, saves and pairs well with.

Don't write a skill to loop over a folder. [`batch` and `run_batch`](agent-cli.md#many-files-in-one-command) repeat the steps, skip finished files and retry failures. A skill can say which steps to choose and which results to check.

## Browse before installing

From a checkout, list skills with `npx skills add . --list`. To install only one in a project, inspect its Markdown and run `npx skills add . --skill subtitle-generator`. To install from GitHub, replace the dot with `r3dbars/tooldrawer` once the wanted skill appears in its list. A listing in a repository does not imply inclusion in a searchable directory.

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

1. **Check that this copy can do it.** The npm package has the video command from 0.8.0. `tooldrawer schema edit-video` fails when it is missing. The command also needs desktop Chrome and downloads about 580 MB the first time. [See the setup and options](agent-cli.md#remove-fillers-and-pauses-locally).
2. **Pass on the returned path.** The result's `path` is the saved MP4. It goes straight into `transcribe` as the input. Transcribing an MP4 needs ffmpeg. In 0.9.0 or later the reply is a short receipt, so open the saved SRT to check the first and last cue.
3. **Read before cutting chosen words.** From 0.12.0 the agent can remove a false start or a sentence. It lists the words with `analyzeOnly`, then passes their numbers as `cuts`. Older copies cut fillers and long pauses only. To click words on screen, use the browser or the hosted panel. The hosted `edit_video` call opens that panel and returns no file.

The subtitles are a separate SRT made from the edited video. Nothing is added to the picture.

For a folder of videos, use one command. It needs 0.9.0 or later, and `npx -y tooldrawer batch --help` fails when it is missing:

```sh
npx -y tooldrawer batch talks/ --steps edit-video,transcribe -o finished --format srt --json
```

If it stops or some files fail, run the same command again. Read the manifest at `manifestPath` for the files that need attention, then check a few of the finished videos and subtitles.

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
