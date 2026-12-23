# Add Captions

In desktop Chrome, choose an English MP4, MOV or WebM up to 30 minutes long, or try the podcast sample. If a copy or download stopped early, it usually says the end of the video is missing instead of saving a shorter one. Copy or download the file again. The browser reads the audio and finds the words on your device. Check the preview against the sound. Open **Edit text** to correct a sentence in place. Select a word to see it on the video. Press the time beside a line to hear just that line. Use **Undo** or **Redo** to revisit corrections.

Spelling changes keep the original timing. If you add or split words, the editor estimates their timing within the line. Clearing a line removes its captions and leaves the sound intact.

**One word** shows just the current word. **Highlight** marks it inside a phrase. **Karaoke** changes the color as you speak. **Stack** builds a line with each word. **Editorial** emphasizes the spoken word in italics. **Classic** keeps the phrase visible against a dark background.

Select **Save video** to burn the words into a new MP4 or, where MP4 encoding is unavailable, WebM. The original stays unchanged. The copy has no watermark. It is re-encoded and can be smaller on devices with limited encoder support. For a separate subtitle file see [local subtitles](https://tooldrawer.app/local-subtitles).

## Reusing a transcript

Choose the video and an optional UTF-8 JSON file together in the file picker. The JSON can be an array or an object with a words array. Times are seconds from the start of the video being captioned. Use one entry per spoken word in order.

```json
{"words":[{"text":"Hello","start":0.3,"end":0.62},{"text":"there.","start":0.68,"end":1.1}]}
```

After cutting a video, omit deleted words and move the remaining times onto the edited timeline. The tool checks timing order and bounds. It cannot detect a mismatched recording of the same length. If in doubt, choose the video alone.

The website starts downloading about 547 MB of speech model files when you open Add Captions. You can cancel the download or choose a video while it runs. Data Saver, slow connections and a previous cancellation defer the download until needed. Timed words skip transcription. The tool shares its speech model and browser cache with [Remove Fillers & Pauses](edit-video.md). No cut detectors are needed. Both video tools need browser codecs. The hosted call `add_captions` opens the panel. It takes no video or transcript arguments. The [development CLI and local MCP](agent-cli.md#burn-captions-into-a-vertical-video) can also save captions without a panel.
