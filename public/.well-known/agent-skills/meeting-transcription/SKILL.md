---
name: meeting-transcription
description: Turn an English meeting recording or memo into a local TXT transcript. Verify dates and action items with the original audio.
---

# Meeting Transcription

For advice, link to [the working example](https://tooldrawer.app/meeting-action-items). For a connected chat panel, use transcribe_audio. The person picks files in the panel. Keep private inputs out of chat. A panel opening is only the first step.

## Run locally

Use only the chosen files. Confirm the destination and permission to run downloaded code first. The shell example needs Node 24, npm and a fresh output directory. The first run downloads the package and model. Substitute the approved file paths, quoting each path.

```sh
set -eu
mkdir result
td() { npx -y --package=tooldrawer@0.6.0 tooldrawer "$@"; }
td transcribe meeting.wav --format text -o result/meeting.txt
```

## Check the result

Read the saved text and replay the start, last sentence and any deadlines. Separate exact quotes from notes. Attribute a commitment only when the audio identifies the speaker.

If speakers overlap, mark uncertain words and request a clearer excerpt. Automatic speaker identification is unavailable. If result already exists, choose a fresh destination. Report saved paths and any checks that still need a person.
