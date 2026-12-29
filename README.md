<a href="https://tooldrawer.app/"><img src="docs/images/showcase/tooldrawer-hero.gif" alt="ToolDrawer · Free AI tools on your device" width="100%"></a>

<p align="center"><a href="https://tooldrawer.app/tools">Try the tools</a> · <a href="#add-tooldrawer-to-your-ai">Connect your AI</a> · <a href="#in-the-terminal">Use the CLI</a> · <a href="#help-build-tooldrawer">Contribute</a></p>

**Eleven free tools. No account.** Pick a sample or drop in your own file. The model downloads to your browser and runs on your device.

## See what you can make

<table>
<tr>
<td width="50%" valign="top"><a href="https://tooldrawer.app/cutout"><img src="docs/images/showcase/headphones-reveal.gif" alt="Remove a background" width="100%"></a><br><strong><a href="https://tooldrawer.app/cutout">Remove a background</a></strong><br>Keep the headphones. Save a transparent PNG.</td>
<td width="50%" valign="top"><a href="https://tooldrawer.app/upscale"><img src="docs/images/showcase/parrot-upscale.gif" alt="Parrot at 224 × 224 compared with the 896 × 896 ToolDrawer result" width="100%"></a><br><strong><a href="https://tooldrawer.app/upscale">Enlarge a small image</a></strong><br>Watch the fine feathers around the parrot’s eye as the divider moves.</td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top"><a href="https://tooldrawer.app/transcribe"><img src="docs/images/showcase/speech-to-text.gif" alt="Transcribe a recording" width="100%"></a><br><strong><a href="https://tooldrawer.app/transcribe">Transcribe a recording</a></strong><br>Replay a word before you save the transcript.</td>
<td width="50%" valign="top"><a href="https://tooldrawer.app/clean-audio"><img src="docs/images/showcase/clean-audio-poster.png" alt="Clean up a recording" width="100%"></a><br><strong><a href="https://tooldrawer.app/clean-audio">Clean up a recording</a></strong><br>Listen for the fan in the pauses between words.</td>
</tr>
</table>

## Give your words a voice

<a href="https://tooldrawer.app/voice"><img src="docs/images/showcase/voiceover.gif" alt="A bakery announcement read aloud, with words highlighted during playback" width="100%"></a>

Paste a script, pick an English voice and listen. Save the take as a WAV. [Watch with sound ↗](https://tooldrawer.app/listing/voiceover-demo.mp4)

## Finish an edit

<img src="docs/images/showcase/hero-pixel.webp" alt="A captioned lighthouse scene, pixel-art headphones on a transparency grid, shortened recording and speaker timeline" width="100%">

- [Remove fillers and long pauses](https://tooldrawer.app/edit-video) while keeping the picture and sound together.
- [Turn a wide shot into a vertical clip](https://tooldrawer.app/reframe-video) that follows the speaker.
- [Find a moment](https://tooldrawer.app/find-moments) and save a clip or still.
- [See who spoke when](https://tooldrawer.app/identify-speakers) in a conversation.
- [Remove background music](https://tooldrawer.app/remove-music) to hear the dialogue.

## Add a voiceover and captions to a video

<a href="https://tooldrawer.app/add-captions"><img src="docs/images/showcase/lighthouse-captioned.gif" alt="A lighthouse and a boat flash back and forth as the narration is captioned" width="100%"></a>

“Every night at sea, the lighthouse blinks twice. And the little boat blinks back.”

For this lighthouse clip, we used [Text to Speech](https://tooldrawer.app/voice) to narrate those two lines, then [Add Captions](https://tooldrawer.app/add-captions) to time the gold highlights to the voice.

## Add ToolDrawer to your AI

Connect ChatGPT, Claude or another MCP client to this address.

```text
https://tooldrawer.app/mcp
```

Try asking *“Open ToolDrawer so I can clean up a noisy voice memo.”* Choose your recording in the tool panel. Files attached to the chat go to your chat provider.

<details>
<summary>Setup guides for ChatGPT and Claude</summary>

[ChatGPT](https://tooldrawer.app/install#chatgpt) · [Claude](https://tooldrawer.app/install#claude) · [Agents & terminal](https://tooldrawer.app/install#agents)

Choose your app above or add `https://tooldrawer.app/mcp` as a remote Model Context Protocol (MCP) server with no authentication. Ask **“Can you clean up a noisy voice memo?”** You should get a panel or a link. Choose your recording there.

**For private work**, open the [website](https://tooldrawer.app/) and choose the file there. ToolDrawer processes it on your device. Your chat provider sees what you put in chat. The hosted server receives tool arguments, including any script your assistant sends. Sharing a result with chat gives the host that result. [Privacy and diagnostics](https://tooldrawer.app/support#privacy)

</details>

<details>
<summary>Connect Claude Code, Codex or Gemini CLI to the hosted panels</summary>

Run the line for your client.

```sh
claude mcp add --transport http --scope user tooldrawer https://tooldrawer.app/mcp
codex mcp add tooldrawer --url https://tooldrawer.app/mcp
gemini mcp add -s user --transport http tooldrawer https://tooldrawer.app/mcp
```

[More clients, including Cursor and VS Code](docs/listings/install-links.md#links-by-client)

</details>

## In the terminal

<img src="docs/images/showcase/terminal.gif" alt="The transcribe command turns kite.wav into a subtitle file" width="100%">

With Node.js 20.12 or newer, try this in an empty folder. The first run downloads the package and each model as needed.

```sh
npx -y --ignore-scripts tooldrawer@latest speak "The red kite sailed over the dunes." -o kite.wav
```

If the first command saved a new `kite.wav`, play it. Then run this in the same folder.

```sh
npx -y --ignore-scripts tooldrawer@latest transcribe kite.wav --format srt -o kite.srt
```

Open `kite.srt` as text. Check the seven words and the cue times against the recording. To run these without a connection, [prepare the models first](docs/agent-cli.md#work-offline-or-retry-a-download).

[CLI guide](docs/agent-cli.md) · [npm package](https://www.npmjs.com/package/tooldrawer)

<details>
<summary>More CLI examples and local media workflows</summary>

The [npm package](https://www.npmjs.com/package/tooldrawer) runs eleven website tools as of version 0.11.0, which added Find Video Moments, Identify Speakers and Remove Background Music. Reframe Video and batch jobs need 0.9.0 or later. Run `npx -y tooldrawer list` to see which tools your copy has. [Compare versions](docs/agent-cli.md#which-tools-are-installed).

To cut the ums and long pauses out of an English video, use version 0.8.0 or later with Google Chrome on a Mac or Windows computer.

```sh
npx -y tooldrawer edit-video talk.mp4 -o talk-edited.mp4
```

The first run downloads about 580 MB. Your agent can pass the new MP4 to `transcribe` for a separate subtitle file. Cutting chosen words, such as a false start, needs a newer command-line version that isn’t published yet. To pick them on screen, use the [browser editor](https://tooldrawer.app/edit-video). [See the `edit-video` options](docs/agent-cli.md#remove-fillers-and-pauses-locally).

With version 0.9.0 or later and the same Chrome, `reframe-video` [turns a wide video into a vertical MP4](docs/agent-cli.md#reframe-video-local) that follows the speaker:

```sh
npx -y tooldrawer reframe-video talk-edited.mp4 -o talk-vertical.mp4
```

If your agent needs to read and write files, [connect the local MCP server](llms-install.md) on the machine that holds them. It runs from npm with one command. Your agent may pass results back to its provider.

With version 0.9.0 or later, an agent can [process a folder with one command](docs/agent-cli.md#many-files-in-one-command). For example, to save a transcript for each meeting, run the command below.

```sh
npx -y tooldrawer batch meetings/ --steps transcribe -o transcripts --json
```

The reply gives counts and a manifest path. The words stay in the files until the agent needs them. Run the same command to resume, or use `run_batch` through local MCP. For a folder of interviews that need shorter pauses and matching subtitles, use `--steps edit-video,transcribe --format srt` with a separate output folder.

[Explore the agent skills](docs/agent-skills.md) · [Try the models](examples/local-media/models.md) · [Search the ONNX directory](https://tooldrawer.app/local-models.html)

[Run five examples with the CLI](examples/local-media/README.md) · [Compare local models](https://tooldrawer.app/local-model-benchmarks.html) · [Reproduce the benchmark](docs/model-benchmarks.md)

</details>

## Tool reference

<details>
<summary>Browser tools, hosted MCP calls and guides</summary>

| Browser | Hosted MCP | Guides |
| --- | --- | --- |
| [Text to Speech](https://tooldrawer.app/voice) | `read_aloud` | [Free text to speech with WAV download](https://tooldrawer.app/free-text-to-speech) · [Make a voiceover for a video](https://tooldrawer.app/ai-voiceover) |
| [Speech to Text](https://tooldrawer.app/transcribe) | `transcribe_audio` | [Transcribe without uploading](https://tooldrawer.app/free-transcription) |
| [Clean Up Audio](https://tooldrawer.app/clean-audio) | `clean_audio` | [Remove background noise from a recording](https://tooldrawer.app/remove-background-noise) |
| [Background Remover](https://tooldrawer.app/cutout) | `cutout` | [Remove a background without uploading](https://tooldrawer.app/remove-background) |
| [Image Upscaler](https://tooldrawer.app/upscale) | `upscale` | [Enlarge a small image up to 4×](https://tooldrawer.app/upscale-small-image) |
| [Remove Fillers & Pauses](https://tooldrawer.app/edit-video) | `edit_video` | [Remove ums and pauses from a video](https://tooldrawer.app/remove-filler-words) |
| [Add Captions](https://tooldrawer.app/add-captions) | `add_captions` | [Show each word as it’s spoken](https://tooldrawer.app/word-by-word-captions) |
| [Reframe Video](https://tooldrawer.app/reframe-video) | `reframe_video` | [Turn a horizontal interview vertical](https://tooldrawer.app/horizontal-to-vertical-video) |
| [Find Video Moments](https://tooldrawer.app/find-moments) | `find_moments` | [Search a video for moments by text or photo](https://tooldrawer.app/find-video-moments) |
| [Identify Speakers](https://tooldrawer.app/identify-speakers) | `identify_speakers` | [See who spoke when in a recording](https://tooldrawer.app/who-is-speaking) |
| [Remove Background Music](https://tooldrawer.app/remove-music) | `remove_music` | [Remove background music from a voice recording](https://tooldrawer.app/remove-background-music) |

The hosted server has 11 panels available through 11 tool calls. Two more calls help an assistant find a tool (`find_tool`) or open one by name (`open_tool`).

[CLI and local MCP names](docs/agent-cli.md) · [Live schemas](https://tooldrawer.app/tools.json) · [Follow a request through the code](docs/architecture.md)

</details>

<details>
<summary>32 step-by-step guides with a working browser tool</summary>

- [Clean a podcast and make a spoken intro](https://tooldrawer.app/podcast-intro)
- [Clean dialogue without losing video sync](https://tooldrawer.app/video-dialogue)
- [Reduce fan noise behind a voice](https://tooldrawer.app/fan-noise)
- [Shorten long pauses in a podcast](https://tooldrawer.app/shorten-podcast-pauses)
- [Check whether cleanup improves a transcript](https://tooldrawer.app/clean-before-transcribing)
- [Clean a long interview in your browser](https://tooldrawer.app/long-interview-audio)
- [Make a noisy voice memo easier to hear](https://tooldrawer.app/clean-voice-memo)
- [Transcribe a recording inside Claude](https://tooldrawer.app/transcribe-audio-in-claude)
- [Find action items in a meeting recording](https://tooldrawer.app/meeting-action-items)
- [Check an address in a voice memo](https://tooldrawer.app/verify-voice-memo)
- [Check an interview quote against the audio](https://tooldrawer.app/interview-quote)
- [Make an SRT file from English speech](https://tooldrawer.app/local-subtitles)
- [Make searchable notes from a lecture clip](https://tooldrawer.app/lecture-notes)
- [Dictate a first draft in the browser](https://tooldrawer.app/record-draft)
- [Proofread a draft by listening to it](https://tooldrawer.app/proofread-aloud)
- [Test a name before saving a voiceover](https://tooldrawer.app/pronounce-names)
- [Record narration for individual slides](https://tooldrawer.app/presentation-narration)
- [Fit a voiceover into a short video](https://tooldrawer.app/voiceover-timing)
- [Make a spoken demo from a terminal](https://tooldrawer.app/agent-narration)
- [Make spoken flashcards for English practice](https://tooldrawer.app/audio-flashcards)
- [Cut out a product for a shop listing](https://tooldrawer.app/product-photo)
- [Prepare a portrait for a speaker slide](https://tooldrawer.app/portrait-cutout)
- [Turn a photo into a transparent sticker](https://tooldrawer.app/transparent-sticker)
- [Double a thumbnail to an exact width](https://tooldrawer.app/double-image-size)
- [Enlarge a transparent PNG for a slide](https://tooldrawer.app/enlarge-transparent-png)
- [Check lettering after enlarging an image](https://tooldrawer.app/upscale-lettering)
- [Add captions to a video](https://tooldrawer.app/add-captions-to-video)
- [Cut long pauses from a talking-head video](https://tooldrawer.app/remove-pauses-from-video)
- [Crop a wide video to 9:16](https://tooldrawer.app/vertical-video-9-16)
- [Find highlight moments in a video](https://tooldrawer.app/find-video-highlights)
- [Identify speakers in an audio recording](https://tooldrawer.app/identify-speakers-in-audio)
- [Remove music from a video and keep the voice](https://tooldrawer.app/remove-music-from-video)

</details>

## Where do my files go?

<img src="docs/images/showcase/files-stay.webp" alt="The model downloads to your device. The recording and cleaned copy stay there. Usage reports can be disabled." width="100%">

On the website, your browser reads the file and saves the result locally. You can turn off usage reports. With a connected assistant, its tool requests can include text such as a script to read aloud.

[What gets reported](docs/telemetry.md#rules) · [Follow a file through the code](docs/architecture.md) · [Inspect the models](src/tools/model-files.json)

## Why I built ToolDrawer

I’m constantly finding incredible AI models on Hugging Face that I want to try. The problem is figuring out how to actually use them.

I wanted to make that as simple as clicking a link.

So I started building little tools that let anyone use these models directly in their browser, for free, on their own device.

I love figuring out how to make these models smaller, faster, and accessible to more people.

The next time you see something really cool on Hugging Face, I want you to be one click away from trying it.

**Found a model you’d love to see in ToolDrawer?** I'd love for you to [contribute](CONTRIBUTING.md) or [open an issue](https://github.com/r3dbars/tooldrawer/issues/new?template=idea.yml) and tell me about it. Let's build this together.

— [Justin](https://github.com/r3dbars)

## Help build ToolDrawer

Try a sample on your phone. Did the first tap do what you expected? Did the saved file match what you saw or heard? [Tell us what happened](https://github.com/r3dbars/tooldrawer/issues/new/choose) with an example we can repeat.

[Run your own copy](CONTRIBUTING.md) · [Design a tool](docs/app-design.md) · [Add a model](docs/new-tool-playbook.md)

---

[MIT license](LICENSE) · [Model notices](public/licenses) · [Security](SECURITY.md) · [Support](SUPPORT.md)
