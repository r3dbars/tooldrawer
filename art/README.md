# Tool icons

Each file in `tools/` is an SVG fragment named for its tool ID. The renderer adds
the tile, lighting and gradients. Center the drawing at (60, 58) in the 120 by 120
view box. Use `url(#main)` for the subject, `url(#soft)` for detail,
`url(#base)` for cutouts and `url(#accent)` for one orange detail.

With Chrome installed, run `node scripts/render-tool-icons.mjs voice` to rebuild
one 360px icon. Omit the ID for the full set. Review the icon at 32px and 80px.
Commit the source and the icon together.
Use `--check` with the same Chrome version to compare the rendered bytes
with the files in `public/art`.
