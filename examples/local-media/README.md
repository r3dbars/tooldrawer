# Local media recipes for agents

Use Node 24, npm and a terminal on macOS or Linux. Run these from the repository root with a fresh destination each time. The `run.mjs` examples use the latest published ToolDrawer and download the models they need. Inference runs on your CPU. If a recording is private, run the command yourself and keep the recording and transcript out of chat.

To hand a whole job to an agent, copy one of the [three agent requests](agent-recipes.md).

## Narrate a script and check what a listener hears

Save your English script as a UTF-8 text file. This recipe uses the checkout's [local package](../../docs/agent-cli.md) with its dependencies installed and the chosen voice and Speech to Text models already cached. Both steps run offline.

```sh
node examples/local-media/narrate.mjs "my script.txt" take-one Heart
```

Open `take-one/narration.wav` and follow along with `narration.srt`. The recipe transcribes the saved WAV in a separate pass, checks that the cues fit the recording and writes the words it heard to `narration.txt`.

The JSON receipt lists the files and duration. If `needsReview` is true, check any warning. When `firstDifference` is a number, it marks the first mismatched word counting from one. Spelling variants, names and numbers can trigger a difference. Even when the words match, listen for pronunciation and check the last cue. To try another voice, change `Heart` to `George` and choose a new folder.

For a second opinion on names or prices, you can transcribe the same WAV with word timing if the Cohere model is already cached. This takes longer. Keep both subtitle files and check the disputed words against the recording.

```sh
node packages/tooldrawer/bin/tooldrawer.mjs transcribe take-one/narration.wav --offline --word-timestamps --no-cache --format srt -o take-one/review.srt
```

## Make a spoken introduction

`node examples/local-media/run.mjs narration take-one`

Play intro.wav. Check that the last word is “noon”. The script also transcribes the WAV to check.txt and checks that word. Edit the sentence in the script to try a different introduction.

## Clean a noisy recording

`node examples/local-media/run.mjs cleanup cleaned recording.wav`

Use a short WAV of someone speaking over a fan. Compare the same quiet phrase in recording.wav and clean.wav at the same volume. Keep the original if the ends of words disappear.

## Make captions from English speech

`node examples/local-media/run.mjs captions subtitles recording.wav`

Open captions.srt in a text editor and import it into your video editor. Check the last cue against the sound. A short recording may produce just one cue. Use audio from the final cut.

## Cut out and enlarge a product

`node examples/local-media/run.mjs product listing product.png`

Start with a small photo such as a 512 × 512 mug. View cutout.png and large.png on a dark background. Inspect the opening inside the handle. The script checks that both PNGs have an alpha channel and that each dimension tripled.

## Prepare a podcast edit

`node examples/local-media/run.mjs podcast episode recording.wav`

This combines cleanup and narration with a plain text transcript. Compare interview.txt with clean.wav, especially names and numbers. Place intro.wav immediately before clean.wav in your editor. Check the transition at listening volume.

## Clean and transcribe an interview offline

With Node 24, the [checkout dependencies](../../docs/agent-cli.md#running-from-a-local-checkout)
and Speech to Text already cached, run this from the repository root. Use a
short English WAV and a new folder outside the checkout. The example reads
the recording into memory.

```sh
node examples/local-media/interview.mjs interview.wav ../review
```

Play `review/clean.wav` beside the original. Open `interview.srt` with the
cleaned audio and check the first and last lines. The recipe checks the
duration and cue order, then writes `interview.txt` from those same cues
so you only transcribe once.

If transcription fails, keep `clean.wav` and `cleanup.json` together. Fix the
cause (for example, point `TOOLDRAWER_CACHE_DIR` back at your prepared cache)
and run the same command with `--resume`. It checks both recordings against
the saved hashes and refuses to replace existing exports.

To try recovery with synthetic speech, cache Text to Speech and Speech to Text
first. Run `node examples/local-media/verify-interview.mjs ../interview-check`
with a new folder. It hides the model cache for one run, retries with your
cache and checks the words, timing, background noise and unchanged original.
Both scripts use the local CLI with `--offline`.

## Use the same models from an agent

Start the local MCP server with `npx -y tooldrawer@latest mcp` in a client that supports stdio. Ask for one job and name the destination. For example, “Clean recording.wav into clean.wav, keep the original and report the saved duration.” Inspect the result before starting the next job. File checks alone cannot tell you whether the voice sounds natural.
