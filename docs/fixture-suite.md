# Versioned Fixture Suite

The permanent reusable fixture suite generates deterministic synthetic and cleared-media inputs across **images**, **audio**, **video**, and **documents**, along with independent ground-truth companions and expected outcomes. Generated binary artifacts stay outside Git (default `dist/fixture-suite/v1.0.0`, ignored by `.gitignore`, or any `--out` path).

## Design principles

1. **Versioned and provenance-tracked.** Every build writes `manifest.json` with `schemaVersion`, `suiteVersion`, SHA-256 digests of every cleared source asset in `public/examples/` and `tests/fixtures/`, and a per-fixture `specHash`. Any change to a recipe or cleared source invalidates `specHash` and triggers deterministic regeneration.
2. **Independent expected outcomes.** Expected assertions and companion ground truths (exact uncomposited alpha masks, 3× high-resolution reference drawings before 3×3 box downsampling, clean reference speech before noise mixing, voice/music reference stems before mixing, speaker turn timelines, filler/pause timestamps, PDF/OCR ground-truth text, invoice CSV/JSON, and warp parameters) come directly from fixture construction and ToolDrawer's documented limits in `src/tools/limits.js` — never by snapshotting a model's output.
3. **Reuse cleared synthetic media, zero new audio generation.** All speech audio fixtures are decoded, sliced, or remixed directly from cleared recordings already committed in `public/examples/` (`speech/v1/*.mp3`, `podcast.mp3`, `street.m4a`) without running TTS or audio-generation models.
4. **Standard, difficult, and failure tiers in every domain.** Every domain includes normal happy-path cases, hard regression traps (thin hair on busy ground, flat cartoon dark eyes, 0 dB noise, 4-speaker overlaps, negative-SNR music beds, leave-alone clean video, skewed/shadowed OCR scans, curved book pages, image-only PDFs), and explicit failure/boundary cases (over-limit image/text dimensions, pure digital silence, video with no audio stream, truncated/corrupt headers, zero-byte files, disguised extensions).
5. **Zero npm dependencies for generation and validation.** Pure Node.js standard library plus `ffmpeg`/`ffprobe` (with `-threads 1` and `+bitexact` flags) ensures byte-for-byte deterministic regeneration across runs and worktrees.

## Where things are

| File | Role |
| --- | --- |
| `scripts/fixtures/catalog.mjs` | Versioned catalog (`SUITE_VERSION`, `SCHEMA_VERSION`), `specHash`, filtering, and schema validation |
| `scripts/fixtures/sources.mjs` | Cleared synthetic media registry referencing committed files in `public/examples/` and `tests/fixtures/` |
| `scripts/fixtures/entries-visual.mjs` | Catalog definitions and independent `expected` contracts for images and video |
| `scripts/fixtures/entries-audio-docs.mjs` | Catalog definitions and independent `expected` contracts for audio and documents |
| `scripts/fixtures/encoders.mjs` | Pure-Node PNG/WAV/PDF encoders and parsers, deterministic 5×7 bitmap font, pixel rasterizer, bilinear warp/downsample, and bitexact `ffmpeg`/`ffprobe` wrappers |
| `scripts/fixtures/builders/images.mjs` | Standard, difficult, and failure image fixtures plus ground-truth masks, 3× hi-res refs, and depth maps |
| `scripts/fixtures/builders/audio.mjs` | Audio fixtures derived from cleared `public/examples/` speech plus clean/stem/turn companions |
| `scripts/fixtures/builders/video.mjs` | Multi-scene, multi-speaker, filler/pause, vertical-caption, video-only, and corrupt MP4/MOV fixtures |
| `scripts/fixtures/builders/documents.mjs` | TTS scripts, SRT/VTT/JSON sidecars, multi-page digital PDF, scanned image-only PDF, clean/skewed OCR PNGs, curved book page, invoice table, and failure fixtures |
| `scripts/fixtures/generate.mjs` | Deterministic, incremental fixture materializer CLI |
| `scripts/fixtures/validate.mjs` | Independent artifact, media-probe, schema, provenance, and two-build determinism validator CLI |
| `scripts/fixtures/run-tools.mjs` | Offline local ToolDrawer CLI verifier (`TOOLDRAWER_DIAGNOSTICS=audit`, zero downloads) |
| `tests/fixture-suite.test.mjs` | Automated offline unit and integration tests run by `npm test` |

## Commands

Generate all 50 fixtures (66 files including ground-truth companions) outside Git:

```sh
node scripts/fixtures/generate.mjs --out dist/fixture-suite/v1.0.0
```

Filter by domain, tier, tool, or fixture ID:

```sh
node scripts/fixtures/generate.mjs --domain documents
node scripts/fixtures/generate.mjs --tool cutout --tier difficult
```

Validate manifest hashes, cleared-source provenance, media/document structure, and prove two-build byte-for-byte determinism:

```sh
node scripts/fixtures/validate.mjs --dir dist/fixture-suite/v1.0.0 --check-determinism
```

Run applicable fixtures against the local ToolDrawer CLI offline (requires existing local model cache and uses audit telemetry labels):

```sh
node scripts/fixtures/run-tools.mjs --dir dist/fixture-suite/v1.0.0 --audit-run local-qa-check
```

Run the automated test suite:

```sh
node --test tests/fixture-suite.test.mjs
```

## Coverage summary

- **Images (13 fixtures):** `cutout`, `upscale`, and future `depth-map` / `ocr` — mug cutout + mask, 180-stroke hair on busy checker + mask, flat cartoon pet eyes false-hole trap + mask, 3× box-downsampled text/shapes + hi-res reference, transparent alpha badge, 1024×584 boundary-limit banner, 3-plane layered depth scene + depth map, cleared photographic daisy, over-side (1025×400), over-pixel (800×800), corrupt PNG, 0-byte PNG, disguised `.jpg`.
- **Audio (13 fixtures):** `transcribe`, `clean-audio`, `identify-speakers`, `remove-music` — clean WAV from cleared `af_heart-radio.mp3`, cleared `podcast.mp3`, 10 dB and 0 dB noisy speech with clean reference WAVs, 2-speaker alternating turns + JSON, 4-speaker overlapping meeting + JSON, 0 dB and -3 dB speech+music stereo mixes with voice/music reference stems, cleared `street.m4a`, pure digital silence WAV, corrupt WAV header, 0-byte WAV, disguised `.mp3`.
- **Video (10 fixtures):** `edit-video`, `add-captions`, `reframe-video`, `find-moments`, and future `scene-detect` / `clip-extract` — filler+pause talking head + marks JSON, leave-alone clean speech video, 2-speaker wide 16:9 with camera cut + layout JSON, 4-scene visual+audio highlight video + scenes JSON, 9:16 vertical caption video + timed-words JSON, cleared 16×16 `camera-clip.mov`, video-only MP4 with no audio stream, corrupt MP4, 0-byte MP4, disguised `.mp4`.
- **Documents (14 fixtures):** `speak`, `identify-speakers`/`add-captions` sidecars, and future `ocr`, `pdf-extract`, `flatten-page`, `table-extract`, `doc-layout`, `deskew-document`, `summarize-document` — standard script, hard pronunciation script, 29,500-char near-limit script, synchronized SRT/VTT/JSON sidecars, 2-page digital PDF + JSON truth, 1-page scanned image-only PDF + JSON truth, clean OCR page PNG + bounding-box truth, +6° skewed shadowed OCR PNG, book-gutter curved page PNG + flat reference PNG, ruled invoice table PNG + CSV/JSON truth, 30,500-char over-limit script, whitespace-only script, corrupt PDF, malformed JSON/SRT sidecars.

## Extending for a new tool

1. Add one or more entries (including at least one difficult or failure case) to `FIXTURE_CATALOG` in `scripts/fixtures/catalog.mjs` with independent `expected` outcomes and fictional `example.com`/`example.org` data only.
2. Implement the deterministic builder case in the matching file under `scripts/fixtures/builders/`.
3. Run `node scripts/fixtures/generate.mjs` and `node scripts/fixtures/validate.mjs --check-determinism`, then `node --test tests/fixture-suite.test.mjs`.
4. Bump `SUITE_VERSION` in `scripts/fixtures/catalog.mjs` when changing existing fixture outputs or adding a breaking manifest field.
