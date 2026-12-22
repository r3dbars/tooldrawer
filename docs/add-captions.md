# Add Captions

In desktop Chrome, choose an English MP4, MOV or WebM up to 30 minutes long, or try the podcast sample. The browser reads the audio and finds the words on your device. Check the preview against the sound. Open **Edit words** and select a word to jump to it and correct its spelling. Changes keep the original word timing.

**One word** shows just the current word. **Highlight** marks it inside a phrase. **Karaoke** changes the color as you speak. **Stack** builds a line with each word. **Editorial** emphasizes the spoken word in italics. **Classic** keeps the phrase visible against a dark background.

Select **Save video** to burn the words into a new MP4 or, where MP4 encoding is unavailable, WebM. The original stays unchanged. The copy has no watermark. It is re-encoded and can be smaller on devices with limited encoder support. For a separate subtitle file see [local subtitles](https://tooldrawer.app/local-subtitles).

## Reusing a transcript

Choose the video and an optional UTF-8 JSON file together in the file picker. The JSON can be an array or an object with a words array. Times are seconds from the start of the video being captioned. Use one entry per spoken word in order.

```json
{"words":[{"text":"Hello","start":0.3,"end":0.62},{"text":"there.","start":0.68,"end":1.1}]}
```

After cutting a video, omit deleted words and move the remaining times onto the edited timeline. The tool checks timing order and bounds. It cannot detect a mismatched recording of the same length. If in doubt, choose the video alone.

Without that file, the tool shares [Edit Video’s speech model](edit-video.md) and browser cache. The first use downloads about 547 MB of model files plus the browser runtime. No cut detectors are needed. Both video tools need browser codecs. The hosted call `add_captions` opens the panel. It takes no video or transcript arguments. There is no npm command.
