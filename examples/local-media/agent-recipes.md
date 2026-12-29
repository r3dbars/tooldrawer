# Three local media jobs to give an agent

Copy a request and its commands together. Replace the example paths with your own.
Use a local agent with terminal access and the [ToolDrawer CLI](../../docs/agent-cli.md)
on its PATH. Run `tooldrawer list --json` to check which tools are installed.
First use can download models. For cached models only, add `--offline` to each media command.

Use fresh output names, preserve originals and check each JSON receipt before
using its output. Stop a chain if a step fails. Keep private media and transcripts
out of chat. Return file paths, any failures and the checks still needed.
If the agent can't listen or watch, have it mark those checks for you.

## Clean an interview and save a transcript

> Reduce the fan noise in interview.wav and give me a WAV and a plain text
> transcript. Keep the pauses so I can find the same moment in the original.
> Compare the durations and listen to a quiet answer at the same volume in both
> files. If cleanup clips words, transcribe the original instead and tell me
> which recording you used. Flag names and numbers that need a second listen.

For English speech up to 12 hours. Run the listening check between commands.
If needed, replace `clean.wav` in the second command with `interview.wav`.

```sh
tooldrawer clean-audio interview.wav -o clean.wav --json
tooldrawer transcribe clean.wav -o interview.txt --json
```

For subtitles, change the destination to `interview.srt`. Replay the first and
last cues against the recording. Their times are estimates.

## Make a vertical clip with captions

> Turn talk.mp4 into a vertical video for review. Keep both speakers in view
> and save a second copy with captions on the picture. Check the spelling of
> names before rendering. Play the final file with sound and check that the
> first and last captions match the speech and leave both faces clear.
> Give me both MP4s and the timing file. Don't post anything.

Start with a finished wide English clip up to 30 minutes long. These commands
use FFmpeg and ffprobe on PATH with H.264 and AAC support. Keep each side
at or below 4096 pixels. Word timing can download about 547 MB. In version 0.11.1,
`--word-timestamps` fails on Node.js 20, so use Node.js 22 or newer.

```sh
TOOLDRAWER_VIDEO_ENGINE=ffmpeg tooldrawer reframe-video talk.mp4 --mode fit --size 720 -o vertical.mp4 --json
tooldrawer transcribe vertical.mp4 --word-timestamps -o words.json --json
```

Fit keeps the whole shot over a blurred background. Review `words.json` locally.
Correct spelling in each word's `text` field, preserving its start and end times.
If you already have matching ToolDrawer word timings, skip transcription.
Regenerate timings if you change the cut.

```sh
TOOLDRAWER_VIDEO_ENGINE=ffmpeg tooldrawer add-captions vertical.mp4 --transcript words.json --style highlight -o social.mp4 --json
```

## Prepare a folder of small product photos

> Remove the backgrounds from the photos directly inside photos/ and make
> transparent PNGs 1500 pixels wide for my listings. Keep the cutouts too.
> Check the dimensions of every final PNG. Inspect a few tricky edges, like
> the inside of a mug handle, against white and black. Report how many
> finished, failed or were left out and where to find each result.

Use a folder of small opaque product shots, for example 512 × 512 JPEGs.
For this target, each image must be at least 500 pixels wide with version 0.11.1,
which stops at 3×. Version 0.12.0 goes to 4×, so 375 pixels is enough. The cutout
sent to the upscaler must fit within 12 MB, 1024 pixels per side and 600,000
pixels total. For larger photos, run just `--steps cutout` without `--width` in a
separate destination.

```sh
tooldrawer batch photos/ --steps cutout,upscale --width 1500 -o listing --json
```

Read `manifestPath` even on partial failure. Use each item's `outputs` to match
files to originals. Check `omitted` for unsupported files and subfolders.
Hidden entries are ignored. To resume an interrupted job, repeat the same
command. Verified successes count toward both `skipped` and `succeeded`, so
don't add them together. If you replace an input or edit a result, use a
fresh destination for that item.
