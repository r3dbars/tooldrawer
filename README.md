[![ToolDrawer · Free AI tools that run on your device](docs/images/drawer.webp)](https://tooldrawer.app/)

<p align="center">
  <a href="https://tooldrawer.app/"><strong>Open ToolDrawer</strong></a> ·
  <a href="#add-tooldrawer-to-your-ai">Connect your AI</a> ·
  <a href="#in-the-terminal">Use the CLI</a> ·
  <a href="docs/architecture.md">How it works</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

[Read a draft aloud](https://tooldrawer.app/free-text-to-speech), [transcribe a voice memo](https://tooldrawer.app/transcribe) or [cut the background out of a photo](https://tooldrawer.app/cutout). Most of the tools work on a phone, and none needs an account or an install.

## Text to Speech

Open [Text to Speech](https://tooldrawer.app/voice) and press **Play**. You'll hear a short story about a radio. Choose **Edit text**, paste your own paragraph and play it again. If you like the take, **Save** gives you a WAV.

The sample can play while the model downloads. Your first custom script may take a little longer.

<p align="center">
  <a href="https://tooldrawer.app/voice"><img width="480" src="docs/images/voice.webp" alt="Text to Speech paused on Every morning, with the words highlighted above the waveform"></a>
</p>

[Watch the voiceover demo](https://tooldrawer.app/listing/voiceover-demo.mp4) · [Make a voiceover for a video](https://tooldrawer.app/ai-voiceover)

## Remove a background or enlarge a photo

Use your own files or download the [headphones](public/examples/studio.webp) and [radio dial](public/examples/dial.webp) from the website examples.

| [Background Remover](https://tooldrawer.app/remove-background) | [Image Upscaler](https://tooldrawer.app/upscale-small-image) |
| --- | --- |
| ![Headphones on a transparent background](docs/images/cutout.webp) | ![An enlarged radio dial beside the original](docs/images/upscale.webp) |
| Choose the headphones. Switch between white and dark to check the headband. Pick **Transparent** and save the PNG. | Choose the dial. Zoom in and drag the divider to compare the tick marks with the original before saving. |

## Clean up a recording or turn it into text

| [Clean Up Audio](https://tooldrawer.app/remove-background-noise) | [Speech to Text](https://tooldrawer.app/free-transcription) |
| --- | --- |
| ![Original and cleaned versions of a street recording with a shared playhead](docs/images/clean-audio.webp) | ![The seven words transcribed from kite.wav, with the recording beside the text](docs/images/transcribe.webp) |
| Try the street recording. Switch between **Original** and **Cleaned** as it plays. Listen for the quiet words before you save the WAV. | Choose a recording or record yourself. Replay names and numbers, fix any mistakes, then copy the words or download a TXT file. |

## Put captions on a video

[Add Captions](https://tooldrawer.app/add-captions) puts the words on an English video as they’re spoken. Choose a video in desktop Chrome, try six styles, fix any mistakes in **Edit text** and select **Save video**. The captions stay visible in the saved copy. [Add captions to a video](https://tooldrawer.app/add-captions-to-video) · [Show each word as it’s spoken](https://tooldrawer.app/word-by-word-captions) · [How caption timing works](docs/add-captions.md)

## Cut words out of a video

Open [Remove Fillers & Pauses](https://tooldrawer.app/edit-video) in Chrome on a computer and choose a video of someone speaking English, up to 30 minutes long. Press **Clean up video** to cut the ums and shorten the long pauses. **Remove fillers** and **Shorten pauses** do one at a time, and you can delete any other words in the transcript. Play the preview before you choose **Save video**. Your original file doesn't change.

The models are about 580 MB on first use and run on your processor. The tool removes parts of a video. It doesn't add captions, music or effects. [Remove ums and pauses from a video](https://tooldrawer.app/remove-filler-words) · [Cut long pauses from a talking-head video](https://tooldrawer.app/remove-pauses-from-video) · [What to check and where the models come from](docs/edit-video.md)

## Make a wide video vertical

Open [Reframe Video](https://tooldrawer.app/reframe-video) in Chrome on a computer and choose a wide video, up to 30 minutes long. It crops to 9:16 and follows the person talking. Select a section on the timeline. You can pick a different person, stack two people or keep the whole picture. Then choose **Save video**. Your original file doesn't change.

The models are about 23 MB. If you want to cut words as well, start with [Remove Fillers & Pauses](https://tooldrawer.app/edit-video). [Turn a horizontal video vertical](https://tooldrawer.app/horizontal-to-vertical-video) · [Crop a wide video to 9:16](https://tooldrawer.app/vertical-video-9-16) · [What to check and where the models come from](docs/reframe-video.md)

## Search footage, identify speakers and remove music

- [Find Video Moments](https://tooldrawer.app/find-moments) indexes a video locally so you can search scenes by text, drop a reference photo or pull highlights. [Search a video for moments by text or photo](https://tooldrawer.app/find-video-moments) · [Find highlight moments in a video](https://tooldrawer.app/find-video-highlights)
- [Identify Speakers](https://tooldrawer.app/identify-speakers) runs local speaker diarization for up to 8 speakers, lets you rename speakers inline and saves JSON, SRT, VTT or TXT. [See who spoke when in a recording](https://tooldrawer.app/who-is-speaking) · [Identify speakers in an audio recording](https://tooldrawer.app/identify-speakers-in-audio)
- [Remove Background Music](https://tooldrawer.app/remove-music) separates spoken dialogue from songs and soundtracks locally so you can preview and save Voice only or Music only. [Remove background music and keep the voice](https://tooldrawer.app/remove-background-music) · [Remove music from a video and keep the voice](https://tooldrawer.app/remove-music-from-video)

## Why I built it

<img align="right" width="182" src="public/art/justin-gpu.webp" alt="Hi, I’m Justin.">

I think some of the most exciting work in AI right now is happening with open-weight models.

Every week, I see something on Hugging Face and think, *Oh, that’s really cool. I know exactly what I’d use that for.*

Then I start figuring out how to actually use it.

Do I need to set up Python? Can I run it with Ollama? Has somebody built an app for this, or am I going to have to build one myself?

Honestly, it’s a bit of a mess. And I think it’s keeping a lot of people from using some really incredible technology.

So I started building the little apps I wish came with these models. I put them all in one place and called it ToolDrawer.

I love figuring out how small I can make a model and still get a good result. Can I get it to run on my phone? Can I send you a link and have it work on yours?

I also built an MCP server so you can use the same tools from your favorite AI agent.

The next time you see something really cool on Hugging Face, I want you to be one click away from trying it.

[Justin on GitHub](https://github.com/r3dbars) · [X @betkerbuilds](https://x.com/betkerbuilds) · [Why I built it](https://tooldrawer.app/#why)

## Add ToolDrawer to your AI

[ChatGPT](https://tooldrawer.app/install#chatgpt) · [Claude](https://tooldrawer.app/install#claude) · [Agents & terminal](https://tooldrawer.app/install#agents)

Choose your app above or add `https://tooldrawer.app/mcp` as a remote Model Context Protocol (MCP) server with no authentication. Ask **“Can you clean up a noisy voice memo?”** You should get a panel or a link. Choose your recording there.

**For private work**, open the [website](https://tooldrawer.app/) and choose the file there. ToolDrawer processes it on your device. Your chat provider sees what you put in chat. The hosted server receives tool arguments, including any script your assistant sends. Sharing a result with chat gives the host that result. [Privacy and diagnostics](https://tooldrawer.app/support#privacy)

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

With [Node.js](https://nodejs.org/) 20.12 or newer, run these in an empty folder. The first command makes the recording in the Speech to Text screenshot. The second reads it back.

```sh
npx -y tooldrawer speak "The red kite sailed over the dunes." -o kite.wav
npx -y tooldrawer transcribe kite.wav
```

Play `kite.wav` and compare it with the transcript. You should see “The red kite sailed over the dunes.”

The [npm package](https://www.npmjs.com/package/tooldrawer) at 0.10.0 or later runs eight website tools. This checkout has eleven, including Find Video Moments, Identify Speakers and Remove Background Music. Reframe Video and batch jobs need 0.9.0 or later. Run `npx -y tooldrawer list` to see which tools your copy has. [Compare versions](docs/agent-cli.md#which-tools-are-installed).

To cut the ums and long pauses out of an English video, use version 0.8.0 or later with Google Chrome on a Mac or Windows computer.

```sh
npx -y tooldrawer edit-video talk.mp4 -o talk-edited.mp4
```

The first run downloads about 580 MB. Your agent can pass the new MP4 to `transcribe` for a separate subtitle file. From version 0.12.0 your agent can also cut chosen words, such as a false start. To pick them on screen, use the [browser editor](https://tooldrawer.app/edit-video). [See the `edit-video` options](docs/agent-cli.md#remove-fillers-and-pauses-locally).

With version 0.9.0 or later and the same Chrome, `reframe-video` [turns a wide video into a vertical MP4](docs/agent-cli.md#reframe-video-local) that follows the speaker:

```sh
npx -y tooldrawer reframe-video talk-edited.mp4 -o talk-vertical.mp4
```

If your agent needs to read and write files, [connect the local MCP server](llms-install.md) on the machine that holds them. It runs from npm with one command. Your agent may pass results back to its provider.

## Tool reference

| Browser | Hosted MCP |
| --- | --- |
| [Text to Speech](https://tooldrawer.app/voice) | `read_aloud` |
| [Speech to Text](https://tooldrawer.app/transcribe) | `transcribe_audio` |
| [Clean Up Audio](https://tooldrawer.app/clean-audio) | `clean_audio` |
| [Background Remover](https://tooldrawer.app/cutout) | `cutout` |
| [Image Upscaler](https://tooldrawer.app/upscale) | `upscale` |
| [Remove Fillers & Pauses](https://tooldrawer.app/edit-video) | `edit_video` |
| [Add Captions](https://tooldrawer.app/add-captions) | `add_captions` |
| [Reframe Video](https://tooldrawer.app/reframe-video) | `reframe_video` |
| [Find Video Moments](https://tooldrawer.app/find-moments) | `find_moments` |
| [Identify Speakers](https://tooldrawer.app/identify-speakers) | `identify_speakers` |
| [Remove Background Music](https://tooldrawer.app/remove-music) | `remove_music` |

The hosted server has 11 panels available through 11 tool calls. Two more calls help an assistant find a tool (`find_tool`) or open one by name (`open_tool`).

[CLI and local MCP names](docs/agent-cli.md) · [Live schemas](https://tooldrawer.app/tools.json) · [Follow a request through the code](docs/architecture.md)

## Local media workflows

With version 0.9.0 or later, an agent can [process a folder with one command](docs/agent-cli.md#many-files-in-one-command). For example, to save a transcript for each meeting, run the command below.

```sh
npx -y tooldrawer batch meetings/ --steps transcribe -o transcripts --json
```

The reply gives counts and a manifest path. The words stay in the files until the agent needs them. Run the same command to resume, or use `run_batch` through local MCP. For a folder of interviews that need shorter pauses and matching subtitles, use `--steps edit-video,transcribe --format srt` with a separate output folder.

[Explore the agent skills](docs/agent-skills.md) · [Try the models](examples/local-media/models.md) · [Search the ONNX directory](https://tooldrawer.app/local-models.html)

[Run five examples with the CLI](examples/local-media/README.md) · [Compare local models](https://tooldrawer.app/local-model-benchmarks.html) · [Reproduce the benchmark](docs/model-benchmarks.md)

<details>
<summary>31 step-by-step guides with a working browser tool</summary>

- [Clean a podcast and make a spoken intro](https://tooldrawer.app/podcast-intro)
- [Clean dialogue without losing video sync](https://tooldrawer.app/video-dialogue)
- [Reduce fan noise behind a voice](https://tooldrawer.app/fan-noise)
- [Shorten long pauses in a podcast](https://tooldrawer.app/shorten-podcast-pauses)
- [Check whether cleanup improves a transcript](https://tooldrawer.app/clean-before-transcribing)
- [Clean a long interview in your browser](https://tooldrawer.app/long-interview-audio)
- [Make a noisy voice memo easier to hear](https://tooldrawer.app/clean-voice-memo)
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

## Help build ToolDrawer

Try a sample on your phone. Did the first tap do what you expected? Did the saved file match what you saw or heard? [Tell us where it went wrong](https://github.com/r3dbars/tooldrawer/issues/new/choose). A short example we can repeat helps more than a private recording.

If you want to write code, [run your fork](CONTRIBUTING.md) and [pick a place to start](docs/README.md). Read [how we design a tool](docs/app-design.md) before adding a control. Have a model in mind? Tell us what you’d use it for and how you’d check the result.

[Support](SUPPORT.md) · [Report a security issue privately](SECURITY.md) · [MIT license](LICENSE) · [Model and library notices](public/licenses/)
