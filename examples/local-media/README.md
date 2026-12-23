# Five local media recipes for agents

Use Node 24, npm and a terminal on macOS or Linux. Run these from the repository root with a fresh destination each time. The runner uses the latest published ToolDrawer and downloads the models it needs. Inference runs on your CPU. If a recording is private, run the command yourself and keep the recording and transcript out of chat.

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

## Use the same models from an agent

Start the local MCP server with `npx -y tooldrawer@latest mcp` in a client that supports stdio. Ask for one job and name the destination. For example, “Clean recording.wav into clean.wav, keep the original and report the saved duration.” Inspect the result before starting the next job. File checks alone cannot tell you whether the voice sounds natural.
