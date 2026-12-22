---
name: free-text-to-speech
description: Make a downloadable English narration WAV from an approved script without a speech API key. Use for voiceovers and slide narration.
---

# Free Text To Speech

For advice, link to [the working example](https://tooldrawer.app/agent-narration). For a connected chat panel, use read_aloud. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node 24, npm and a fresh output directory. The first run downloads the package and model. Substitute the approved file paths, quoting each path.

```sh
set -eu
mkdir result
td() { npx -y --package=tooldrawer@0.6.0 tooldrawer "$@"; }
td speak --text-file script.txt -v Heart -o result/narration.wav
```

## Check the result

Use the approved text in script.txt. Listen for the first sentence, names, numbers and the end of the last sentence. Keep captions in the original spelling.

If pronunciation is off, try a phonetic spelling in a separate copy and compare just that sentence. Voice cloning is unsupported. If result already exists, choose a fresh destination. Report saved paths and any checks that still need a person.
