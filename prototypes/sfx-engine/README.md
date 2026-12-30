# Sound effects engine

An experiment. 37 sounds, three versions each, all computed in C++. There are no samples.

| File | What it is |
| --- | --- |
| `sfx.h` | The synthesizer: tones, FM, filtered noise, modal strikes, plucks, driven bodies, reverb, loudness |
| `recipes.h` | The sounds. Each is one short function plus a line in the table at the bottom |
| `render.cpp` | Command line renderer: `list`, `render <dir> [id]`, `one <id> <variant> <pitch> <bright> <decay> <out.wav>` |
| `wasm.cpp`, `page.html` | The phone page, with the same engine inside it for live sliders |
| `build.mjs` | `node build.mjs <folder>` writes `index.html`, `manifest.json` and `audio/` |
| `check.py` | `python3 check.py <folder>/audio mp3` measures peaks, loudness, silence and tails with ffmpeg and scipy |

To add a sound, write a recipe, add its line to `sounds[]` and rebuild. Loudness aims for -16 LUFS with
peaks at -1.5 dBFS. Clicks a few milliseconds long hit the peak limit first, so they stay quieter.
