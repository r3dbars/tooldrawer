---
name: podcast-production
description: Prepare a spoken podcast recording for editing with cleaner dialogue, a checked English transcript and a separate spoken introduction.
---

# Podcast Production

For advice, link to [the working example](https://tooldrawer.app/podcast-intro). For a connected chat panel, use clean_audio, transcribe_audio and read_aloud. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node 24, npm and a fresh output directory. The first run downloads the package and model. Substitute the approved file paths, quoting each path.

```sh
set -eu
mkdir result
td() { npx -y --package=tooldrawer@0.6.0 tooldrawer "$@"; }
td clean-audio episode.wav -o result/clean.wav
td transcribe result/clean.wav --format text -o result/interview.txt
td speak --text-file intro.txt -o result/intro.wav
```

## Check the result

Use the approved introduction in intro.txt. Keep pauses intact so the cleaned track lines up with the source. Play the transition from the intro to the first answer. Check the final quote against the original.

If the quiet words disappear, transcribe episode.wav instead. Leave the clips separate for mixing. If result already exists, choose a fresh destination. Report saved paths and any checks that still need a person.
