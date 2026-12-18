// Control IDs for the photos area. Fixed developer labels only, each "photos.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// Emitted by src/tools/photos.js (Erase, Trace, Upscale) and src/tools/sticker.js.
export default [
  "photos.erase_apply",
  "photos.erase_brush_size",
  "photos.erase_clear",
  "photos.erase_compare",
  "photos.erase_edit_marks",
  "photos.erase_save_png",
  "photos.erase_stroke",
  "photos.erase_undo",
  "photos.sticker_save_gif",
  "photos.trace_detail",
  "photos.trace_ink",
  "photos.trace_save_pdf",
  "photos.trace_save_png",
  "photos.upscale_detail",
  "photos.upscale_export_width",
  "photos.upscale_save_png",
  "photos.upscale_show_enhanced",
  "photos.upscale_show_original",
  "photos.upscale_zoom",
];
