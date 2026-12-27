# Sample provenance

Where the sample media, fonts and logos in this repository came from. Each entry says how we know. This page records sources. It does not grant a license. Model and library notices are in [public/licenses](../public/licenses/).

- **Verified** means the file was compared with a public source or its embedded metadata was read.
- **Project record** means the code, file names or commit history say so.
- **Maintainer statement** means the maintainer reports it and the repository has no separate record.
- **Unrecorded** means no source was found. Do not assume one.

Checked December 26, 2026.

## Third-party files

| Files | Source | Basis |
| --- | --- | --- |
| `public/examples/jfk.wav` | 11 seconds of President John F. Kennedy's inaugural address, January 20, 1961. Downmixed to 16 kHz mono from [the Transformers.js sample](https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav) | Verified: converting that file with ffmpeg gives identical audio samples. The JFK Library lists its [recording of the ceremony](https://www.jfklibrary.org/asset-viewer/archives/jfkwha-001) as public domain. Which master the excerpt was cut from is unrecorded |
| `public/fonts/inter.woff2`, `public/fonts/inter-display.woff2` | [Inter](https://github.com/rsms/inter) 4.001 by The Inter Project Authors, SIL Open Font License 1.1. License text: [Inter-OFL.txt](../public/fonts/Inter-OFL.txt) | Verified from the name table in each font. The files are smaller than the upstream web fonts. The steps that made them are unrecorded |
| ToolDrawer wordmark in `src/brand.js` | Letter outlines based on Inter, then edited | Project record: comments in the file |
| `public/art/apps/claude-color.svg`, `public/art/apps/openai.svg` | [Lobe Icons](https://github.com/lobehub/lobe-icons), MIT. Notice: [lobe-icons.txt](../public/licenses/lobe-icons.txt) | Verified: identical to the published icon files |
| `public/art/apps/github-white.svg` | GitHub mark. Not the Lobe Icons drawing | The source download is unrecorded |

Product names and logos belong to their owners. An icon license does not grant trademark rights. The logos identify the apps ToolDrawer works with.

## Generated speech

These clips are synthetic voices reading project text. No person was recorded for them.

| Files | Voice model | Basis |
| --- | --- | --- |
| `public/examples/speech/` files starting `af_`, `am_`, `bf_` or `bm_` | [Kokoro 82M](https://huggingface.co/hexgrad/Kokoro-82M), Apache 2.0 | Project record: voice IDs |
| `public/examples/speech/` files starting `quick_rosie` or `quick_bruno` | [Kitten TTS Nano 0.2](https://huggingface.co/KittenML/kitten-tts-nano-0.2), Apache 2.0 | Project record: [quick-voices.js](../src/tools/quick-voices.js) |
| `public/examples/speech/` files starting `quick_luna` or `quick_jasper` | [Kitten TTS Nano 0.8](https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8), Apache 2.0 | Project record: [quick-voices.js](../src/tools/quick-voices.js) |
| Name clips in `public/examples/voices/names/` | Kokoro, Kitten TTS and [Phonon](https://huggingface.co/gradium/phonon-voices), Apache 2.0 | Project record: voice names and the commits that added them |
| `src/home/chapters/voice/assets/` | Kokoro | Project record: voice names |
| `src/home/chapters/video/assets/messy.mp3` and `clean.mp3` | Kokoro, voice `af_bella` | Project record: `take.json` beside them |

## Samples made in the browser

The Remove Background Music sample mixes a Kokoro clip with music made by code in [sample.js](../src/tools/remove-music/sample.js). The Find Moments sample is drawn and scored by code in [sample.js](../src/tools/find-moments/sample.js).

## Artwork

The maintainer reports creating the project's original artwork with AI. That statement was not made file by file. The generator, prompts and dates are not recorded here.

It is the only record for the illustrations and characters in `public/art/`, `src/home/chapters/` and `src/home/parts/header/`. It has not been confirmed for the photo-style pictures below.

| Files | Shows |
| --- | --- |
| `public/examples/podcast.webp` | A podcast host at a microphone |
| `public/examples/macaw.webp`, `src/home/chapters/ask/assets/parrot.webp`, `src/home/chapters/upscale/assets/parrot-small.webp` | A blue and yellow macaw |
| `public/examples/studio.webp`, `src/home/chapters/cutout/assets/headphones.webp` | Headphones |
| `public/examples/dial.webp` | A radio dial |
| `public/art/drawer.webp` | An orange drawer of audio gear |

`parrot-big.webp` is the Image Upscaler's output for `parrot-small.webp`, as [the chapter's markup](../src/home/chapters/upscale/markup.mjs) says. Other cutouts and enlargements carry the same open question as the picture they came from.

Listing pictures in `public/listing/` are captures of ToolDrawer made by [listing-media.mjs](../scripts/listing-media.mjs). A sample picture visible in a capture keeps its own provenance.

## Unrecorded

These files have no source on record. Confirm each one or replace it.

- `public/examples/original.mp3`, its cleaned copy `clean.mp3`, and `public/examples/street.m4a`: who speaks and where the background noise came from
- `src/home/chapters/clean/assets/noisy.mp3` and `clean.mp3`: the same two questions
- `src/home/chapters/transcribe/assets/recording.mp3`, `src/home/chapters/ask/assets/george.mp3`, `public/examples/george.mp3` and `public/examples/podcast.mp3`: the voice. Two file names suggest Kokoro's George
- `public/examples/story.mp4`: the picture and the voice
- `public/examples/daisy.png` and `public/examples/butterfly.png`: how they were drawn
- `tests/fixtures/camera-clip.mov` and `scripts/parity/upscale-text.png`: how they were made

## Adding a sample

Add a row in the same change. Give the file, the source link, its license or public domain basis, and what you changed. For generated media, name the tool and the date. If you cannot name a source, use a different file.
