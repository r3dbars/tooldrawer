# How can I turn a noisy talk into a vertical video with captions for free?

This private checkout recipe saves a 720 × 1280 MP4 on your computer. It uses the local ToolDrawer CLI and FFmpeg offline. No account, browser or paid service is involved.

Use a short English MP4 with one synchronized audio track. The native editor accepts up to five minutes and 4096 pixels per side. This recipe requires stream durations and start times near zero for both tracks. Have FFmpeg with libx264 and AAC, ffprobe, the [built package](../../docs/agent-cli.md#edit-video-from-a-source-checkout), its canvas dependency and the verified video models ready first. Choose a new folder under an existing directory.

```sh
node prototypes/video-workflow/run.mjs --input talk.mp4 --out review
```

1. Compare the original with `edited.mp4` around each cut. The receipt counts fillers and pauses separately. Either count can be zero.
2. Listen to `clean.wav` and compare it with the edited audio. Cleanup produces mono sound only. FFmpeg copies the edited picture and replaces its audio with AAC in `clean.mp4`. A second pause edit would put speech out of sync.
3. Watch `vertical.mp4`. Automatic framing can pick the wrong person or keep the whole frame. Add `--fit` with a new output folder to keep the entire picture without tracking models.
4. Play `finished.mp4` through the last sentence. Check spelling and timing. Captions are recognized from the vertical edit and burned into the picture. Keep the uncaptioned copy for corrections.

The command writes one JSON receipt with paths, counts, durations and file hashes. It checks each file before passing it on. A failure exits 1, identifies the failed stage and marks dependent steps skipped. Keep the earlier files for review. Fix the input or missing dependency and use a fresh output folder to retry. No files are uploaded. Keep receipts and media private.

## Reproduce

From the repository root, run the format and failure tests with FFmpeg and ffprobe. The second command also runs all four local CLI tools on the editor's synthetic speech sample with added noise and a black picture. It checks cuts, noise reduction, retained speech, audio continuity, frame size and visible caption pixels. It cannot judge speaker selection or spelling.

```sh
node --test prototypes/video-workflow/run.test.mjs
TD_VIDEO_PROOF=1 node --test prototypes/video-workflow/run.test.mjs
```
