# Dust and scratch repair trial

For someone digitizing prints, make a separate copy with fewer light and dark specks so they can compare details before keeping it. This private CPU prototype uses neighboring pixels. It runs offline with Node 24.2+ or 26 and needs no weights or npm install.

From the repository root, run the synthetic damage checks or try an authorized PNG fixture with a **new** output path.

```sh
node --test prototypes/restore-photo/restore.test.mjs
node prototypes/restore-photo/run.mjs input.png cleaned.png
```

The JSON receipt gives the output path, dimensions and count of pixels changed. Zero changes is valid. Compare the two files at full size, especially lettering, eyes and thin lines. Keep the original. Isolated highlights may be mistaken for dust. The filter skips the outermost pixels and can leave parts of narrow scratches. It cannot rebuild missing areas, correct fading or restore faces.

Use one opaque, non-interlaced 8-bit grayscale or RGB PNG, with or without an opaque alpha channel. No palettes or animation. Each side must be 3–4096 pixels, up to 4 million pixels total and 12 MB. The copy keeps the pixel dimensions and drops metadata, including orientation and color profiles. Supply an upright sRGB scan.

The tests inject dust and two curved or slanted scratches into clean references. Only the scorer sees the reference and damage mask. It checks luminance PSNR, RGB error in damaged areas, how many damaged pixels improved or worsened and changes to intact pixels. It also measures a 3×3 median filter and repeats the repair on the clean inputs.
